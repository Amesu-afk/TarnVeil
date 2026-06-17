import { Link } from 'react-router-dom'
import PageShell from './PageShell'

// Временная заглушка раздела на время Фазы 0 (каркас готов, наполнение — следующими шагами).
export default function PageStub({
  title,
  subtitle,
  legacy,
}: {
  title: string
  subtitle: string
  legacy?: boolean
}) {
  return (
    <PageShell>
      <div className="page-stub">
        <div className="page-stub-badge">🛠</div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
        <p className="page-stub-hint">
          Каркас и навигация готовы. Эту страницу наполним на следующем шаге — по одной, как договорились.
        </p>
        {legacy && (
          <p className="page-stub-hint">
            <Link to="/legacy">Открыть текущий (рабочий) интерфейс →</Link>
          </p>
        )}
      </div>
    </PageShell>
  )
}
