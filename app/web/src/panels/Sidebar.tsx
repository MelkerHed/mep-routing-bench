import { ArrowUpIcon, PlusIcon, SparklesIcon, XIcon, ZapIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { assist, type Assist, type Floor, type Objective, type Rules } from '../api'
import { usd } from '../cables'
import { RulesPanel } from './Rules'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupText, InputGroupTextarea } from '@/components/ui/input-group'
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarRail, SidebarSeparator,
} from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

export type Scenario = { id: string; name: string; rules: Rules; objective: Objective }
/** A solved scenario's two costs; null when no design meets its rules; undefined while it is still solving. */
export type Summary = { build: number; life: number } | null

/** Words in, a new scenario out. The assistant only writes rules; the solver and the checker do the engineering. */
function Ask({ floor, rules, objective, onApply }: { floor: Floor; rules: Rules; objective: Objective; onApply: (a: Assist) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [spent, setSpent] = useState(0)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); box.current?.focus() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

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
        onApply(a); setText('')
        toast.success(`New scenario: ${a.name}`, { description: [a.summary, a.unsupported].filter(Boolean).join(' '), duration: 8000 })
      }
    } catch (e) {
      toast.error('The assistant could not do that', { description: e instanceof Error ? e.message : String(e) })
    } finally { setBusy(false) }
  }

  return (
    <InputGroup className="bg-background">
      <InputGroupTextarea ref={box} name="instruction" autoComplete="off" rows={2} value={text} maxLength={500} disabled={busy} aria-label="Describe a change"
        placeholder="Describe a change: no cable on the north feeder…" className="min-h-14 text-sm"
        onChange={e => setText(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() } }} />
      <InputGroupAddon align="block-end">
        <InputGroupText className="text-xs"><SparklesIcon />{spent > 0 ? `Claude · ${usd(spent, 3)} this session` : 'Claude writes the rules'}</InputGroupText>
        <InputGroupButton variant="default" size="icon-xs" className={cn('ml-auto rounded-full', text.trim().length < 3 && 'opacity-40')} disabled={busy} aria-label="Send" onClick={() => void send()}>
          {busy ? <Spinner role="presentation" aria-label={undefined} /> : <ArrowUpIcon />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}

type Props = {
  floor: Floor | null
  scenarios: Scenario[]
  active: Scenario
  summaryOf: (s: Scenario) => Summary | undefined
  onSelect: (id: string) => void
  onAdd: () => void
  onDelete: (id: string) => void
  onAssist: (a: Assist) => void
  setRules: (f: (r: Rules) => Rules) => void
  setObjective: (o: Objective) => void
  onAllow: (a: string, b: string) => void
  onPick: (edge: string) => void
}

export function AppSidebar({ floor, scenarios, active, summaryOf, onSelect, onAdd, onDelete, onAssist, setRules, setObjective, onAllow, onPick }: Props) {
  return (
    <Sidebar>
      <SidebarHeader className="h-12 flex-row items-center gap-2.5 border-b px-4">
        <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"><ZapIcon className="size-3.5" /></span>
        <span className="font-semibold">Cable design</span>
      </SidebarHeader>
      <SidebarContent>
        {floor && (
          <SidebarGroup className="px-3 pt-3">
            <Ask floor={floor} rules={active.rules} objective={active.objective} onApply={onAssist} />
          </SidebarGroup>
        )}
        <SidebarGroup role="group" aria-label="Scenarios" className="px-3">
          <SidebarGroupLabel className="px-1">Scenarios</SidebarGroupLabel>
          <SidebarGroupAction aria-label="New scenario" title="New scenario" className="right-4" onClick={onAdd}><PlusIcon /></SidebarGroupAction>
          <SidebarGroupContent>
            <SidebarMenu>
              {scenarios.map(s => {
                const sum = summaryOf(s)
                return (
                  <SidebarMenuItem key={s.id}>
                    <SidebarMenuButton size="lg" isActive={s.id === active.id} aria-current={s.id === active.id || undefined} className="h-auto flex-col items-start gap-0.5 px-2 py-1.5" onClick={() => onSelect(s.id)}>
                      <span className="w-full truncate pr-5 leading-5 font-medium">{s.name}</span>
                      {sum === undefined ? <Skeleton className="mt-1 h-3 w-28" />
                        : <span className="num w-full truncate text-xs font-normal text-muted-foreground">{sum ? `${usd(sum.build)} build · ${usd(sum.life)} lifetime` : 'No feasible design'}</span>}
                    </SidebarMenuButton>
                    {scenarios.length > 1 && <SidebarMenuAction showOnHover aria-label={`Delete ${s.name}`} className="top-2!" onClick={() => onDelete(s.id)}><XIcon /></SidebarMenuAction>}
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarSeparator className="mx-4" />
        <SidebarGroup role="group" aria-label="Design rules" className="p-4">
          {floor ? <RulesPanel floor={floor} rules={active.rules} setRules={setRules} objective={active.objective} setObjective={setObjective} onAllow={onAllow} onPick={onPick} />
            : <div className="flex flex-col gap-3" aria-busy><Skeleton className="h-8 w-full" /><Skeleton className="h-40 w-full" /></div>}
        </SidebarGroup>
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  )
}
