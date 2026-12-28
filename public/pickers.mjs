// Native selects own the value and events. Dashboard and embedded Vyn share
// a searchable, keyboard-accessible sheet, even inside a scrolling card.
const triggers = new WeakMap()

function nameOf(select) {
  return select.getAttribute('aria-label') || select.labels[0]?.textContent || 'Choose an option'
}

export function syncPicker(select) {
  const button = triggers.get(select)
  if (!button) return
  const label = select.selectedOptions[0]?.textContent || select.dataset.empty || 'No options'
  button.hidden = select.hidden
  button.disabled = select.disabled || !select.options.length
  button.firstElementChild.textContent = label
  button.setAttribute('aria-label', nameOf(select) + ', ' + label)
  if (button.disabled || button.hidden) button.dialog?.close()
}

export function setChoices(select, options, value) {
  select.replaceChildren(...options.map(({ label, value, meta }) => {
    const option = new Option(label, value)
    if (meta) option.dataset.meta = meta
    return option
  }))
  if (options.some(choice => choice.value === value)) select.value = value
  syncPicker(select)
}

function openPicker(select, trigger) {
  const dialog = document.createElement('dialog')
  dialog.className = 'picker-dialog'
  dialog.dataset.picker = select.id
  dialog.setAttribute('aria-labelledby', 'picker-title')
  dialog.innerHTML = `
    <div class="picker-heading">
      <h2 id="picker-title"></h2>
      <button type="button" aria-label="Close options">×</button>
    </div>
    <input type="search" aria-label="Search options" placeholder="Search" autocomplete="off">
    <div class="picker-options"></div>
    <p hidden role="status">No matches</p>`
  dialog.querySelector('h2').textContent = nameOf(select)
  dialog.querySelector('button').onclick = () => dialog.close()
  const list = dialog.querySelector('.picker-options')
  const search = dialog.querySelector('input')
  search.hidden = select.options.length <= 8
  const buttons = Array.from(select.options, option => {
    const button = document.createElement('button')
    button.type = 'button'
    button.disabled = option.disabled
    button.setAttribute('aria-pressed', String(option.selected))
    const label = document.createElement('span')
    label.textContent = option.label
    if (option.dataset.meta) {
      const meta = document.createElement('small')
      meta.textContent = option.dataset.meta
      label.append(meta)
    }
    button.append(label)
    button.onclick = () => {
      dialog.close()
      // A live refresh can replace the options while the sheet is open.
      if (select.disabled || !Array.from(select.options).some(current =>
        current.value === option.value && !current.disabled)) return
      select.value = option.value
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return button
  })
  list.append(...buttons)
  search.oninput = () => {
    const query = search.value.trim().toLowerCase()
    for (const button of buttons) button.hidden = !button.textContent.toLowerCase().includes(query)
    dialog.querySelector('p').hidden = buttons.some(button => !button.hidden)
  }
  dialog.onkeydown = event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const available = buttons.filter(button => !button.hidden && !button.disabled)
    if (!available.length) return
    const index = available.indexOf(document.activeElement)
    const next = event.key === 'ArrowDown' ? index + 1 : Math.max(0, index) - 1
    available[(next + available.length) % available.length].focus()
  }
  dialog.onclick = event => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect()
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close()
    }
  }
  dialog.onclose = () => {
    trigger.setAttribute('aria-expanded', 'false')
    trigger.dialog = null
    dialog.remove()
  }
  document.body.append(dialog)
  trigger.dialog = dialog
  trigger.setAttribute('aria-expanded', 'true')
  const selected = buttons[select.selectedIndex]
  if (selected) selected.autofocus = true
  dialog.showModal()
  selected?.scrollIntoView({ block: 'nearest' })
}

export function installPickers() {
  if (!window.HTMLDialogElement?.prototype.showModal) return
  for (const select of document.querySelectorAll('select')) {
    if (triggers.has(select)) continue
    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = 'picker-trigger'
    trigger.setAttribute('aria-haspopup', 'dialog')
    trigger.setAttribute('aria-expanded', 'false')
    trigger.append(document.createElement('span'))
    trigger.onclick = () => openPicker(select, trigger)
    triggers.set(select, trigger)
    select.after(trigger)
    select.classList.add('picker-source')
    select.addEventListener('change', () => syncPicker(select))
    new MutationObserver(() => syncPicker(select)).observe(select, {
      attributeFilter: ['disabled', 'hidden'], childList: true,
    })
    syncPicker(select)
  }
}
