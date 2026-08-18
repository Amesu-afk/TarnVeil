// Development-only checkpoint switch, on screen during a call.
//
// Every number that ranks these models was measured offline on a speech corpus.
// None of them says which one sounds right, and three separate times this week a
// change that measured well turned out to be audible in a way the metric did not
// show. So the checkpoints are switchable live, mid-call: the worker swaps its
// ONNX session in place, which costs a fraction of a second of audio and makes
// two models comparable while talking instead of across a reload.
//
// Plain DOM rather than a component, and imported only under import.meta.env.DEV:
// this is scaffolding for a listening test and must not reach the React tree
// that ships.

export interface ModelChoice {
  name: string
  label: string
  hint: string
}

// Suppression figures are dB against the click, measured on continuous streams
// with a background floor. "artefact" is the peak of what the model adds to
// clean speech, against the level of the voice - the column that has matched
// what was actually heard.
export const MODEL_CHOICES: ModelChoice[] = [
  {
    name: 'smartnet-v7-hardmine',
    label: 'прод',
    hint: 'речь 9.8 / пауза 19.9 · артефакт 2.06',
  },
  {
    name: 'smartnet-v8c-labels',
    label: 'v8c',
    hint: 'починена разметка транзиентов · речь 11.0 / пауза 22.9 · артефакт 2.58',
  },
  {
    name: 'smartnet-v9-crestflux',
    label: 'v9',
    hint: '+ crest и flux в лоссе · речь 11.4 / пауза 24.5 · артефакт 2.82',
  },
  {
    name: 'smartnet-v11-ghost',
    label: 'v11',
    hint: '+ ghost-цель под речью · речь 12.4 / пауза 27.5 · артефакт 2.20',
  },
]

let panel: HTMLElement | null = null

export function mountModelPanel(
  apply: (name: string) => void,
  current: string,
  subscribe: (listener: (name: string, state: 'loading' | 'ready' | 'failed') => void) => void,
): void {
  if (panel) return
  const root = document.createElement('div')
  root.dataset.smartnetModel = 'panel'
  root.style.cssText = [
    'position:fixed',
    'right:16px',
    'bottom:16px',
    'z-index:2147483000',
    'display:flex',
    'flex-direction:column',
    'gap:6px',
    'padding:10px 12px',
    'border-radius:10px',
    'background:rgba(20,18,30,0.92)',
    'border:1px solid rgba(255,255,255,0.14)',
    'font:12px/1.4 system-ui,sans-serif',
    'color:#e8e6f0',
    'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
  ].join(';')

  const title = document.createElement('div')
  title.textContent = 'Модель шумодава (dev)'
  title.style.cssText = 'opacity:0.65'
  const row = document.createElement('div')
  row.style.cssText = 'display:flex;gap:6px'
  const note = document.createElement('div')
  note.style.cssText = 'opacity:0.6;max-width:280px;min-height:2.8em'

  const buttons: HTMLButtonElement[] = []
  const paint = (name: string, state: 'loading' | 'ready' | 'failed') => {
    for (const button of buttons) {
      const active = button.dataset.name === name
      button.style.background = active ? '#7c5cff' : 'rgba(255,255,255,0.08)'
      button.style.color = active ? '#fff' : '#d6d3e0'
      button.style.opacity = state === 'loading' && active ? '0.6' : '1'
    }
    const choice = MODEL_CHOICES.find((item) => item.name === name)
    const prefix = state === 'loading' ? 'грузится… ' : state === 'failed' ? 'не загрузилась: ' : ''
    note.textContent = prefix + (choice?.hint ?? name)
  }

  for (const choice of MODEL_CHOICES) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = choice.label
    button.dataset.name = choice.name
    button.style.cssText = [
      'cursor:pointer',
      'border:0',
      'border-radius:6px',
      'padding:5px 9px',
      'font:inherit',
    ].join(';')
    button.addEventListener('click', () => {
      paint(choice.name, 'loading')
      apply(choice.name)
    })
    buttons.push(button)
    row.append(button)
  }

  root.append(title, row, note)
  document.body.append(root)
  panel = root
  subscribe(paint)
  paint(current, 'ready')
}

export function unmountModelPanel(): void {
  panel?.remove()
  panel = null
}
