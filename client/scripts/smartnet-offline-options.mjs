export function parseSmartNetOfflineArgs(argv) {
  const positional = []
  let model = null, maskLookahead = false, profile = 'model-only', profileExplicit = false
  let probabilities = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--model' || arg === '--profile' || arg === '--probabilities') {
      const value = argv[++i]
      if (!value || value.startsWith('--')) throw new Error(`нужно значение ${arg}`)
      if (arg === '--model') model = value
      else if (arg === '--probabilities') probabilities = value
      else { profile = value; profileExplicit = true }
    } else if (arg === '--mask-lookahead') maskLookahead = true
    else if (arg === '--no-mask-lookahead') maskLookahead = false
    else if (arg.startsWith('--')) throw new Error(`неизвестный параметр ${arg}`)
    else positional.push(arg)
  }
  if (positional.length !== 2) throw new Error('нужны вход.wav и выход.wav')
  if (!['model-only', 'production'].includes(profile)) throw new Error('профиль: model-only или production')
  if (profile === 'production' && maskLookahead) throw new Error('обычный SmartNet не использует mask-lookahead')
  return { input: positional[0], output: positional[1], model, maskLookahead, profile, profileExplicit,
    ...(probabilities ? { probabilities } : {}) }
}
