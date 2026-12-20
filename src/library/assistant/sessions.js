const blank = () => ({ id: crypto.randomUUID(), title: '', updated: Date.now(), messages: [] })

export function restoreChats(raw) {
  if (Array.isArray(raw)) {
    const messages = raw.filter(m => !m.pending)
    const chat = { ...blank(), messages, title: messages.find(m => m.role === 'user')?.display?.slice(0, 48) || '', updated: 0 }
    return { active: chat.id, chats: [chat] }
  }
  if (!raw?.chats?.some(c => c.id === raw.active) || !raw.chats.every(c => Array.isArray(c.messages))) {
    throw new Error('对话记录格式异常')
  }
  return raw
}

export function newChat(data) {
  const empty = data.chats.find(c => !c.messages.length)
  if (empty) return { ...data, active: empty.id }
  const chat = blank()
  return { active: chat.id, chats: [chat, ...data.chats] }
}

export function removeChat(data, id) {
  const chats = data.chats.filter(c => c.id !== id)
  if (!chats.length) return restoreChats([])
  return { chats, active: data.active === id ? chats[0].id : data.active }
}

export function updateChat(data, messages) {
  const chat = data.chats.find(c => c.id === data.active)
  const title = chat.title || messages.find(m => m.role === 'user')?.display?.slice(0, 48) || ''
  return { ...data, chats: [{ ...chat, title, messages, updated: Date.now() }, ...data.chats.filter(c => c !== chat)] }
}
