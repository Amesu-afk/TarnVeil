import type { ReactNode } from 'react'
import { cx } from '../../lib/ui'

// Двухколоночная область раздела сообщества: центр (скролл) + опц. правая панель.
// Левый сабнав даёт CommunityLayout, поэтому здесь только центр и правая.
export default function CmSection({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className={cx('cmu-2col', !right && 'no-right')}>
      <main className="cmu-center">{children}</main>
      {right && <aside className="cmu-right">{right}</aside>}
    </div>
  )
}
