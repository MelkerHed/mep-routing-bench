import { ArrowUpIcon, SparklesIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { assist, type Assist, type Floor, type Objective, type Rules } from '../api'
import { usd } from '../cables'
import { Heading } from './Rules'
import type { Scenario } from './Sidebar'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupText, InputGroupTextarea } from '@/components/ui/input-group'
import { Message, MessageContent } from '@/components/ui/message'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

type Props = {
  floor: Floor
  rules: Rules
  objective: Objective
  /** Scenarios an instruction made, oldest first: the conversation so far. */
  log: Scenario[]
  active: string
  onApply: (a: Assist, instruction: string) => void
  onSelect: (id: string) => void
  /** Over the drawing instead of docked in the result panel: full screen. Only the last exchange shows. */
  floating?: boolean
}

/** Words in, a new scenario out. The assistant only writes rules; the solver and the checker do the engineering. */
export function Assistant({ floor, rules, objective, log, active, onApply, onSelect, floating }: Props) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [spent, setSpent] = useState(0)
  const box = useRef<HTMLTextAreaElement>(null), end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); box.current?.focus() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [log.length, busy])

  async function send() {
    const instruction = text.trim()
    if (instruction.length < 3 || busy) return
    setBusy(true)
    try {
      const a = await assist({ floor: floor.id, instruction, rules, objective })
      setSpent(s => s + a.cost_usd)
      const changed = JSON.stringify([a.rules, a.objective]) !== JSON.stringify([rules, objective])
      if (!changed) toast.warning('Nothing changed', { description: a.unsupported || a.summary })
      else {
        onApply(a, instruction); setText('')
        if (a.unsupported) toast.warning('Partly applied', { description: a.unsupported, duration: 8000 })
      }
    } catch (e) {
      toast.error('The assistant could not do that', { description: e instanceof Error ? e.message : String(e) })
    } finally { setBusy(false) }
  }

  return (
    <section aria-label="Assistant" className={cn('flex shrink-0 flex-col gap-2', floating
      ? 'fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-20 w-[min(34rem,calc(100%-1.5rem))] -translate-x-1/2 animate-in rounded-xl border bg-background/90 p-2 shadow-lg backdrop-blur duration-300 fade-in slide-in-from-bottom-3'
      : 'border-t bg-sidebar p-4')}>
      {!floating && <div className="-mb-1"><Heading action={spent > 0 && <span className="num text-xs text-muted-foreground">{usd(spent, 3)} this session</span>}>Assistant</Heading></div>}
      {(log.length > 0 || busy) && (
        <div className={cn('flex flex-col gap-2.5 overflow-y-auto overscroll-contain', floating ? 'max-h-24 px-1' : 'max-h-44')} aria-label="Instructions so far" aria-live="polite">
          {(floating ? log.slice(-1) : log).map(s => (
            <div key={s.id} className="flex flex-col gap-1">
              <Message align="end"><MessageContent><Bubble variant="muted" align="end" className="max-w-[92%]"><BubbleContent className="px-2.5 py-1.5 leading-5">{s.ask}</BubbleContent></Bubble></MessageContent></Message>
              <Message><MessageContent>
                <Bubble variant="ghost">
                  <BubbleContent asChild>
                    <button type="button" aria-current={s.id === active || undefined} onClick={() => onSelect(s.id)}
                      className={cn('rounded-md! px-1.5! py-1! leading-5', s.id === active && 'bg-muted!')}>
                      <span className="font-medium">{s.name}</span>{s.note && <span className="text-muted-foreground"> · {s.note}</span>}
                    </button>
                  </BubbleContent>
                </Bubble>
              </MessageContent></Message>
            </div>
          ))}
          {busy && <div className="flex items-center gap-2 px-1.5 text-muted-foreground" role="status"><Spinner role="presentation" aria-label={undefined} />Writing the rules…</div>}
          <div ref={end} />
        </div>
      )}
      <InputGroup className="bg-background">
        <InputGroupTextarea ref={box} name="instruction" autoComplete="off" rows={floating ? 1 : 2} value={text} maxLength={500} disabled={busy} aria-label="Describe a change"
          placeholder="Describe a change: no cable on the north feeder…" className={cn('text-sm', floating ? 'min-h-8' : 'min-h-14')}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } }} />
        <InputGroupAddon align="block-end">
          <InputGroupText className="text-xs"><SparklesIcon />Claude writes the rules</InputGroupText>
          <InputGroupButton variant="default" size="icon-xs" className={cn('ml-auto rounded-full', text.trim().length < 3 && 'opacity-40')} disabled={busy} aria-label="Send" onClick={() => void send()}>
            {busy ? <Spinner role="presentation" aria-label={undefined} /> : <ArrowUpIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </section>
  )
}
