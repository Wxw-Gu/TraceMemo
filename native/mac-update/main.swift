import AppKit
import CryptoKit
import Security

private let appName = "TraceMemo.app"
private let binary = "/Contents/MacOS/TraceMemo"
private let helper = "/Contents/Resources/tm-update"
private let fm = FileManager.default

private enum Failure: String, Error {
    case arguments, path, busy, signature, identity, architecture, archive
    case handshake, stillRunning, interrupted, exchange, launch, launchUnconfirmed, unhealthy, rollback, cleanup
}

private func check(_ condition: Bool, _ error: Failure) throws {
    if !condition { throw error }
}

private func hex<S: Sequence>(_ bytes: S) -> String where S.Element == UInt8 {
    bytes.map { String(format: "%02x", $0) }.joined()
}

private func resolved(_ path: String) -> String? {
    guard let raw = realpath(path, nil) else { return nil }
    defer { free(raw) }
    return String(cString: raw)
}

private func canonical(_ path: String) -> Bool {
    resolved(path)?.utf8.elementsEqual(path.utf8) == true
}

private func executable(_ pid: pid_t) -> String? {
    var path = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
    guard proc_pidpath(pid, &path, UInt32(path.count)) > 0 else { return nil }
    return String(cString: path)
}

private func waitUntil(_ seconds: TimeInterval, _ condition: () -> Bool) -> Bool {
    let end = ProcessInfo.processInfo.systemUptime + seconds
    repeat {
        if condition() { return true }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
    } while ProcessInfo.processInfo.systemUptime < end
    return condition()
}

private func processRunning(_ pid: pid_t) -> Bool {
    kill(pid, 0) == 0 || errno != ESRCH
}

private func processStart(_ pid: pid_t) -> String? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
    return "\(info.pbi_start_tvsec).\(info.pbi_start_tvusec)"
}

private enum LaunchState {
    case idle, pending, running(pid_t, String)
}

private func noProcesses(in app: String) -> Bool {
    let count = proc_listallpids(nil, 0)
    guard count > 0 else { return false }
    var pids = [pid_t](repeating: 0, count: Int(count) + 256)
    let n = pids.withUnsafeMutableBytes { proc_listallpids($0.baseAddress, Int32($0.count)) }
    guard n > 0, n < pids.count else { return false }
    for pid in pids.prefix(Int(n)) where pid > 0 {
        if let path = executable(pid), path.hasPrefix(app + "/"), path != app + helper {
            return false
        }
    }
    return true
}

private struct Entry {
    let file: FileHandle
    let info: stat
    var fd: Int32 { file.fileDescriptor }

    init(_ path: String, directory: Bool = true) throws {
        try check(canonical(path), .path)
        let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | (directory ? O_DIRECTORY : 0))
        try check(fd >= 0, .path)
        file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var s = stat()
        try check(fstat(fd, &s) == 0, .path)
        if !directory {
            try check(s.st_mode & S_IFMT == S_IFREG && s.st_nlink == 1 && s.st_uid == getuid(), .path)
        }
        info = s
    }

    func matches(_ path: String) -> Bool {
        var s = stat()
        return canonical(path) && lstat(path, &s) == 0 && s.st_dev == info.st_dev && s.st_ino == info.st_ino
    }

    func requirePrivate() throws {
        try check(info.st_uid == getuid() && info.st_mode & 0o777 == 0o700, .path)
    }

    func lock() throws {
        try check(flock(fd, LOCK_EX | LOCK_NB) == 0, .busy)
    }
}

private func checkLinks(_ root: URL) throws {
    var failed = false
    guard let files = fm.enumerator(at: root, includingPropertiesForKeys: [.isSymbolicLinkKey],
                                    errorHandler: { _, _ in failed = true; return false }) else {
        throw Failure.path
    }
    for case let entry as URL in files {
        if try entry.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true { continue }
        let link = try fm.destinationOfSymbolicLink(atPath: entry.path)
        try check(entry.path.hasPrefix(root.path + "/Contents/Frameworks/") && !link.hasPrefix("/") &&
                  !link.split(separator: "/").contains("..") &&
                  resolved(entry.path)?.hasPrefix(root.path + "/") == true, .path)
    }
    try check(!failed, .path)
}

private func verifyApp(_ path: String, version: String, hash: String) throws {
    let url = URL(fileURLWithPath: path)
    try checkLinks(url)
    var code: SecStaticCode?
    let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate)
    var info: CFDictionary?
    guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
          SecStaticCodeCheckValidity(code, flags, nil) == errSecSuccess,
          SecCodeCopySigningInformation(code, [], &info) == errSecSuccess,
          let digest = (info as? [String: Any])?[kSecCodeInfoUnique as String] as? Data,
          hex(digest) == hash else { throw Failure.signature }

    let plist = path + "/Contents/Info.plist"
    guard canonical(plist), let data = fm.contents(atPath: plist),
          let properties = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          properties["CFBundleIdentifier"] as? String == "com.tracememo.app",
          properties["CFBundleExecutable"] as? String == "TraceMemo",
          properties["CFBundleShortVersionString"] as? String == version else { throw Failure.identity }

    #if arch(arm64)
    let cpu: UInt8 = 12
    #elseif arch(x86_64)
    let cpu: UInt8 = 7
    #else
    #error("Unsupported macOS architecture")
    #endif
    for file in [path + binary, path + helper] {
        guard canonical(file), fm.isExecutableFile(atPath: file),
              let handle = FileHandle(forReadingAtPath: file),
              let bytes = try? handle.read(upToCount: 8),
              bytes == Data([0xcf, 0xfa, 0xed, 0xfe, cpu, 0, 0, 1]) else { throw Failure.architecture }
    }
}

private struct Transaction {
    let oldPID: pid_t
    let target, work, candidate, archive, cache: String
    let oldVersion, newVersion, oldHash, newHash, sha: String
    let parentDir, workDir, before, after, cacheDir, zip: Entry

    init(_ a: [String], watching: Bool) throws {
        guard a.count == 11, let pid = pid_t(a[1]), pid > 1, let size = Int64(a[9]), size > 0,
              a[4] != a[5], getuid() == geteuid(), geteuid() != 0 else { throw Failure.arguments }
        oldPID = pid
        target = a[2]
        work = a[3]
        candidate = work + "/" + appName
        oldVersion = a[4]
        newVersion = a[5]
        newHash = a[6]
        archive = a[7]
        sha = a[8]
        oldHash = a[10]
        let parent = (target as NSString).deletingLastPathComponent
        cache = (archive as NSString).deletingLastPathComponent
        let suffix = (work as NSString).lastPathComponent
        try check(target == parent + "/" + appName && work == parent + "/" + suffix &&
                  suffix.range(of: "^\\.tracememo-update-[A-Za-z0-9]+$", options: .regularExpression) != nil &&
                  !target.hasPrefix("/Volumes/") && !target.contains("/AppTranslocation/") &&
                  cache.hasSuffix("/mac-update-cache") && !cache.hasPrefix(target + "/") &&
                  !cache.hasPrefix(work + "/") && archive == cache + "/" + sha + ".zip", .path)
        let expectedParent = watching ? target + helper : target + binary
        try check(executable(getpid()) == target + helper && executable(getppid()) == expectedParent &&
                  (watching || getppid() == oldPID), .arguments)
        parentDir = try Entry(parent)
        workDir = try Entry(work)
        try workDir.requirePrivate()
        before = try Entry(target)
        after = try Entry(candidate)
        let device = parentDir.info.st_dev
        try check([workDir, before, after].allSatisfy { $0.info.st_dev == device }, .path)
        cacheDir = try Entry(cache)
        try cacheDir.requirePrivate()
        zip = try Entry(archive, directory: false)
        try check(zip.info.st_size == size && zip.info.st_mode & 0o022 == 0, .archive)
    }

    func log(_ message: String) {
        let fd = openat(cacheDir.fd, "installation.log", O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return }
        defer { close(fd) }
        var s = stat()
        guard fstat(fd, &s) == 0, s.st_mode & S_IFMT == S_IFREG, s.st_uid == getuid(), s.st_nlink == 1 else { return }
        let record = "\(ISO8601DateFormatter().string(from: Date())) \(message)\n"
        _ = record.withCString { write(fd, $0, record.utf8.count) }
    }

    func requireLayout(swapped: Bool) throws {
        try check(parentDir.matches((target as NSString).deletingLastPathComponent) &&
                  workDir.matches(work) && (swapped ? after : before).matches(target) &&
                  (swapped ? before : after).matches(candidate), .path)
    }

    func verify() throws {
        try requireLayout(swapped: false)
        try check(cacheDir.matches(cache) && zip.matches(archive), .archive)
        try zip.file.seek(toOffset: 0)
        var digest = SHA256()
        var bytes: Int64 = 0
        while let chunk = try zip.file.read(upToCount: 1 << 20), !chunk.isEmpty {
            bytes += Int64(chunk.count)
            try check(bytes <= zip.info.st_size, .archive)
            digest.update(data: chunk)
        }
        try check(bytes == zip.info.st_size && hex(digest.finalize()) == sha, .archive)
        try verifyApp(target, version: oldVersion, hash: oldHash)
        try verifyApp(candidate, version: newVersion, hash: newHash)
    }

    func swap(rollback: Bool) throws {
        try requireLayout(swapped: rollback)
        try check(noProcesses(in: target) && noProcesses(in: candidate), .stillRunning)
        try check(renameatx_np(parentDir.fd, appName, workDir.fd, appName, UInt32(RENAME_SWAP)) == 0,
                  rollback ? .rollback : .exchange)
        try requireLayout(swapped: !rollback)
    }

    func launch(_ challenge: String? = nil) throws -> pid_t {
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        config.allowsRunningApplicationSubstitution = false
        config.promptsUserIfNeeded = false
        let keep = ["HOME", "CFFIXED_USER_HOME", "WXE_USER_DATA", "TMPDIR"]
        var env = ProcessInfo.processInfo.environment.filter { keep.contains($0.key) }
        if let challenge {
            env["TRACEMEMO_UPDATE_CHALLENGE"] = challenge
            env["TRACEMEMO_UPDATE_WORK"] = work
        }
        config.environment = env
        var result: pid_t?
        NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: target), configuration: config) { app, _ in
            DispatchQueue.main.async { result = app?.processIdentifier ?? -1 }
        }
        guard waitUntil(30, { result != nil }), let pid = result else { throw Failure.launchUnconfirmed }
        try check(pid > 1, .launch)
        try check(executable(pid) == target + binary, processRunning(pid) ? .launchUnconfirmed : .launch)
        return pid
    }

    func awaitHealth(_ pid: pid_t, _ challenge: String) throws {
        let expected = Data("\(challenge)\n\(pid)\n\(newVersion)\n".utf8)
        let healthy = waitUntil(90) {
            if !processRunning(pid) { return true }
            guard let file = try? Entry(work + "/healthy", directory: false),
                  file.info.st_size == expected.count, file.info.st_mode & 0o777 == 0o600 else { return false }
            return (try? file.file.read(upToCount: expected.count + 1)) == expected
        }
        try check(healthy && !waitUntil(3, { !processRunning(pid) }) && executable(pid) == target + binary, .unhealthy)
        try requireLayout(swapped: true)
    }
}

private func send(_ line: String, to pipe: FileHandle = .standardOutput) throws {
    try pipe.write(contentsOf: Data((line + "\n").utf8))
}

private func expect(_ line: String, from pipe: FileHandle) throws {
    for byte in (line + "\n").utf8 {
        var event = pollfd(fd: pipe.fileDescriptor, events: Int16(POLLIN), revents: 0)
        guard poll(&event, 1, 30_000) == 1, let received = try pipe.read(upToCount: 1),
              received.first == byte else { throw Failure.handshake }
    }
}

private extension Transaction {
    func cleanup(swapped: Bool) throws {
        try requireLayout(swapped: swapped)
        // 只删除已核对身份的应用和回执；目录中混入其他文件时保留它们。
        try check(fchdir(workDir.fd) == 0, .cleanup)
        try fm.removeItem(atPath: appName)
        _ = unlinkat(workDir.fd, "healthy", 0)
        try check(fchdir(parentDir.fd) == 0 && workDir.matches(work) &&
                  unlinkat(parentDir.fd, (work as NSString).lastPathComponent, AT_REMOVEDIR) == 0, .cleanup)
        if swapped && cacheDir.matches(cache) && zip.matches(archive) {
            try check(unlinkat(cacheDir.fd, (archive as NSString).lastPathComponent, 0) == 0, .cleanup)
        }
    }

    func recover(_ state: LaunchState) throws {
        if after.matches(target) {
            try requireLayout(swapped: true)
            try verifyApp(candidate, version: oldVersion, hash: oldHash)
            switch state {
            case .pending:
                // 系统可能稍后才完成启动，此时扫描不到进程也不能交换目录。
                log("launchUnconfirmed_backupRetained")
                return
            case .running(let pid, let start):
                if let app = NSRunningApplication(processIdentifier: pid),
                   executable(pid) == target + binary, processStart(pid) == start {
                    _ = app.terminate()
                }
            case .idle:
                break
            }
            guard waitUntil(12, {
                if case .running(let pid, _) = state, processRunning(pid) { return false }
                return noProcesses(in: target) && noProcesses(in: candidate)
            }) else {
                log("stillRunning_backupRetained")
                return
            }
            try verifyApp(candidate, version: oldVersion, hash: oldHash)
            do { try swap(rollback: true) } catch Failure.stillRunning {
                log("stillRunning_backupRetained")
                return
            }
            log("rolledBack")
        }
        try requireLayout(swapped: false)
        guard waitUntil(5, { noProcesses(in: candidate) }) else {
            log("failedVersionStillRunning")
            return
        }
        if !processRunning(oldPID) && noProcesses(in: target) {
            try verifyApp(target, version: oldVersion, hash: oldHash)
            _ = try launch()
            log("restartedPrevious")
        }
        try cleanup(swapped: false)
    }

    // 两个目录各自持锁，交换后在健康确认前仍不能开始第二次更新。
    func watch() throws {
        try after.lock()
        try send("READY")
        guard readLine() == "GO" else { return }
        var state = LaunchState.idle
        while let line = readLine() {
            if line == "COMMIT" { return }
            if line == "DENIED" { state = .idle; continue }
            let fields = line.split(separator: " ")
            if fields.count == 2, let pid = pid_t(fields[0]), pid > 1 {
                state = .running(pid, String(fields[1]))
            } else {
                state = .pending
            }
        }
        // 主助手在交换后被终止时，匿名管道 EOF 同样触发恢复。
        log("uncommitted")
        try recover(state)
    }

    func install() throws {
        try before.lock()
        try verify()
        let watchdog = Process()
        watchdog.executableURL = URL(fileURLWithPath: target + helper)
        watchdog.arguments = Array(CommandLine.arguments.dropFirst()) + ["--watch"]
        let control = Pipe()
        let ready = Pipe()
        watchdog.standardInput = control
        watchdog.standardOutput = ready
        watchdog.standardError = FileHandle.nullDevice
        try watchdog.run()
        let pipe = control.fileHandleForWriting
        var state = LaunchState.idle
        var started = false
        do {
            try expect("READY", from: ready.fileHandleForReading)
            try send("READY")
            try expect("GO", from: .standardInput)
            started = true
            try send("GO", to: pipe)
            log("waitingForExit")
            try check(waitUntil(25) { !processRunning(oldPID) && noProcesses(in: target) }, .stillRunning)
            try verify()
            try check(watchdog.isRunning, .interrupted)
            try swap(rollback: false)
            log("exchanged")
            try verifyApp(target, version: newVersion, hash: newHash)
            let challenge = UUID().uuidString
            state = .pending
            try send("LAUNCHING", to: pipe)
            let pid: pid_t
            let start: String
            do {
                pid = try launch(challenge)
                guard let identity = processStart(pid) else {
                    throw processRunning(pid) ? Failure.launchUnconfirmed : Failure.launch
                }
                start = identity
            } catch Failure.launch {
                state = .idle
                try send("DENIED", to: pipe)
                throw Failure.launch
            }
            state = .running(pid, start)
            try send("\(pid) \(start)", to: pipe)
            log("waitingForHealth")
            try awaitHealth(pid, challenge)
            try verifyApp(target, version: newVersion, hash: newHash)
            try check(executable(pid) == target + binary && processStart(pid) == start, .unhealthy)
            try send("COMMIT", to: pipe)
        } catch {
            log((error as? Failure ?? .interrupted).rawValue)
            try? pipe.close()
            watchdog.waitUntilExit()
            if started && watchdog.terminationStatus != 0 {
                try after.lock()
                try recover(state)
            }
            throw error
        }
        watchdog.waitUntilExit()
        try requireLayout(swapped: true)
        log("installed")
        do { try cleanup(swapped: true) } catch { log("cleanup") }
    }
}

private func main() throws {
    signal(SIGPIPE, SIG_IGN)
    var args = CommandLine.arguments
    let watching = args.last == "--watch"
    if watching { args.removeLast() }
    let transaction = try Transaction(args, watching: watching)
    if watching {
        do { try transaction.watch() } catch {
            transaction.log("recoveryFailed")
            throw error
        }
    } else {
        try transaction.install()
    }
}

do {
    try main()
} catch {
    try? send("ERROR " + (error as? Failure ?? .interrupted).rawValue, to: .standardError)
    exit(1)
}
