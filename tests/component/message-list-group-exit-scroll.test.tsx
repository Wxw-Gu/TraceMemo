import React from 'react'
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MessageList } from '../../src/renderer/src/components/chat/MessageList'
import type { Contact, Message } from '../../src/shared/types'

const groupContact: Contact = {
  m_nsUsrName: 'fixture-group@chatroom',
  m_nsNickName: '产品测试群',
  md5: 'f'.repeat(32),
  type: 'group'
}

const sampleMessages: Message[] = [
  {
    id: 'm1',
    from: 'user',
    type: '文本',
    datetime: '2026-12-29 18:20',
    content: '第一条消息',
    isSender: false,
    senderId: 'wxid_member_a',
    name: '张三',
    createTime: 1_798_539_600
  },
  {
    id: 'm2',
    from: 'user',
    type: '文本',
    datetime: '2026-12-29 18:25',
    content: '第二条消息',
    isSender: false,
    senderId: 'wxid_member_b',
    name: '李四',
    createTime: 1_798_539_900
  }
]

function setScrollGeometry(
  el: HTMLElement,
  geometry: { scrollTop: number; scrollHeight: number; clientHeight: number }
): void {
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    writable: true,
    value: geometry.scrollTop
  })
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    writable: true,
    value: geometry.scrollHeight
  })
  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    writable: true,
    value: geometry.clientHeight
  })
}

describe('MessageList 顶部预加载触发', () => {
  it('向上滚动进入 240px 预加载区间即触发加载，向下滚动不误触发', () => {
    const onReachTop = vi.fn(async () => undefined)
    const listRef = React.createRef<HTMLDivElement>()
    const bottomRef = React.createRef<HTMLDivElement>()

    const { container } = render(
      <MessageList
        contact={groupContact}
        messages={sampleMessages}
        hiddenMessageCount={0}
        isGroupChat
        showAvatar
        listRef={listRef}
        bottomRef={bottomRef}
        onScroll={() => undefined}
        onReachTop={onReachTop}
        onImageClick={() => undefined}
      />
    )

    const scroller = container.querySelector('.message-list') as HTMLElement
    // 模拟初次滚到底部：向下滚动不应触发加载。
    setScrollGeometry(scroller, { scrollTop: 900, scrollHeight: 1500, clientHeight: 600 })
    fireEvent.scroll(scroller)
    expect(onReachTop).not.toHaveBeenCalled()

    // 快速向上滚动到距顶 180px（尚未撞顶 48px）即应提前触发加载。
    setScrollGeometry(scroller, { scrollTop: 180, scrollHeight: 1500, clientHeight: 600 })
    fireEvent.scroll(scroller)
    expect(onReachTop).toHaveBeenCalledOnce()
  })

  it('已到达最早历史记录时不再重复触发 onReachTop', () => {
    const onReachTop = vi.fn(async () => undefined)
    const listRef = React.createRef<HTMLDivElement>()
    const bottomRef = React.createRef<HTMLDivElement>()

    const { container } = render(
      <MessageList
        contact={groupContact}
        messages={sampleMessages}
        hiddenMessageCount={0}
        messageHistoryStatus="end"
        isGroupChat
        showAvatar
        listRef={listRef}
        bottomRef={bottomRef}
        onScroll={() => undefined}
        onReachTop={onReachTop}
        onImageClick={() => undefined}
      />
    )

    const scroller = container.querySelector('.message-list') as HTMLElement
    setScrollGeometry(scroller, { scrollTop: 0, scrollHeight: 1500, clientHeight: 600 })
    fireEvent.scroll(scroller)
    expect(onReachTop).not.toHaveBeenCalled()
  })
})
