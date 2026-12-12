import { useEffect, useRef } from 'react'
import type { ReactNode, ButtonHTMLAttributes } from 'react'
import { X } from 'lucide-react'

export function Button({
  title,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button type="button" aria-label={title} title={title} className={'icon ' + className} {...props}>
      {children}
    </button>
  )
}
export function Modal({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-initial]')?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialog-content">
        <div className="dialog-title">
          <strong>{title}</strong>
          <Button title="关闭" onClick={close}>
            <X />
          </Button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function State({ children }: { children: ReactNode }) {
  return <div className="state">{children}</div>
}
export function Status({ on }: { on: boolean }) {
  return <i className={'dot' + (on ? ' on' : '')} />
}
