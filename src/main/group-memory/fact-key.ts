export function preferenceKey(value: string): string {
  const text = value.replace(/[\s。！!]/g, '').toLowerCase()
  if (
    /不|没|偶尔|仅|只在|如果|除非|曾经|以前|之前|过去|现在|最近|今天|昨天|有时|周末|但是|可能|打算|玩笑|讨厌|戒|改用|时候|才/.test(
      text
    )
  )
    return ''
  const focus = text.match(
    /^(?:经常吃([^，,]+)[，,])?(?:我|本人)?(?:最|很|特别|非常)?(?:喜欢|喜爱|爱好|爱吃)(?:吃)?([^，,、和与或但也且]+)$/
  )
  const object = focus?.[2] ?? text.match(/^(?:我)?对([^，,、和与或但也且]+)情有独钟$/)?.[1]
  if (!object || object.length < 2 || object.length > 16) return ''
  if (focus?.[1] && !focus[1].endsWith(object.slice(-2))) return ''
  return object
}
