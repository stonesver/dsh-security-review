// rc.3 loads the browser entry as a classic script, before a conversation exists.
window.__ModuleLoader__.load({ id: 'dsh-security-review', factory: () => ({ apply(ctx) {
  const host = document.createElement('aside')
  host.setAttribute('aria-label', '安全规范审查')
  const root = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = `
    :host{position:fixed;z-index:1001;right:16px;top:54px;width:min(396px,calc(100vw - 32px));
      max-height:calc(100vh - 80px);overflow:auto;background:#fafbf8;color:#1b302d;border:1px solid #d4ded8;
      border-radius:16px;box-shadow:0 8px 40px #173c3221;font:14px/1.6 -apple-system,BlinkMacSystemFont,sans-serif}
    header{display:flex;align-items:center;justify-content:space-between;font-size:15px;font-weight:600;
      padding:12px 12px 10px 18px;border-bottom:1px solid #dde6df}
    header span:before{content:'';display:inline-block;width:6px;height:12px;margin-right:8px;background:#127765;border-radius:4px}
    p{white-space:pre-wrap;overflow-wrap:anywhere;margin:14px 18px;line-height:1.8;user-select:text}
    code{display:block;overflow-wrap:anywhere;background:#e7efea;color:#225249;margin:0 18px 12px;
      padding:10px;border-radius:8px;font:12px/1.6 ui-monospace,monospace;user-select:all}
    button{border:0;border-radius:9px;padding:6px 10px;font:inherit;cursor:pointer;color:inherit;background:transparent}
    button:hover{background:#e1ece6}footer{margin:0 18px 16px;text-align:right}
    footer button{font-size:13px;color:white;background:#146854;padding:7px 14px}footer button:hover{background:#104d40}
    [hidden]{display:none}
  `
  function el(parent, tag, text) {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    parent.append(node)
    return node
  }
  root.append(style)
  const header = el(root, 'header')
  el(header, 'span', '安全规范审查')
  const close = el(header, 'button', '关闭')
  const message = el(root, 'p')
  message.setAttribute('role', 'status')
  const path = el(root, 'code')
  const footer = el(root, 'footer')
  const copy = el(footer, 'button', '复制报告路径')
  close.onclick = () => host.remove()
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(path.textContent)
      copy.textContent = '已复制'
    } catch {
      copy.textContent = '请选中上方路径复制'
    }
  }
  ctx.on('command/executed', (_session, name, result) => {
    if (name !== 'security-review' || !result.text) return
    const lines = result.text.split('\n')
    const hasPath = lines.at(-1).endsWith('/report.html')
    path.hidden = footer.hidden = !hasPath
    path.textContent = hasPath ? lines.pop() : ''
    copy.textContent = '复制报告路径'
    message.textContent = lines.join('\n')
    document.body.append(host)
  })
  ctx.effect(() => () => host.remove())
} }) })
