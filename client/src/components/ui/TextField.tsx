import { useId, type InputHTMLAttributes } from 'react'
import './textField.css'

// Поле ввода с подписью, подсказкой и ошибкой. Подпись связана через htmlFor/id
// (id генерируется, если не передан): текст ошибки не должен попадать в имя поля.
export default function TextField({
  label,
  hint,
  error,
  className,
  id,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label?: string; hint?: string; error?: string }) {
  const autoId = useId()
  const inputId = id ?? autoId
  return (
    <div className={className ? `ui-field ${className}` : 'ui-field'}>
      {label && <label className="ui-field-label" htmlFor={inputId}>{label}</label>}
      <input {...rest} id={inputId} className="ui-input" aria-invalid={error ? true : undefined} />
      {error ? (
        <span className="ui-field-error" role="alert">{error}</span>
      ) : hint ? (
        <span className="ui-field-hint">{hint}</span>
      ) : null}
    </div>
  )
}
