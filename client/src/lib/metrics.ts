type MarketingGoal =
  | 'pwa_install_clicked'
  | 'pwa_installed'
  | 'share_clicked'
  | 'guest_started'
  | 'registration_started'
  | 'windows_download'
  | 'android_download'

type YandexMetrika = (counterId: number, method: 'reachGoal', goal: MarketingGoal) => void

export function reachMarketingGoal(goal: MarketingGoal): void {
  const ym = (window as Window & { ym?: YandexMetrika }).ym
  if (typeof ym === 'function') ym(110766970, 'reachGoal', goal)
}
