import { PlusIcon, XIcon, ZapIcon } from 'lucide-react'
import type { Floor, Objective, Rules } from '../api'
import { usd } from '../cables'
import { RulesPanel } from './Rules'
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarSeparator,
} from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'

/** `ask` and `note` are set on a scenario the assistant made: the instruction, and what it changed. */
export type Scenario = { id: string; name: string; rules: Rules; objective: Objective; ask?: string; note?: string }
/** A solved scenario's two costs; null when no design meets its rules; undefined while it is still solving. */
export type Summary = { build: number; life: number; cable_m: number; loss_w: number; cable_usd?: number; install_usd?: number; tray_usd?: number } | null

type Props = {
  floor: Floor | null
  scenarios: Scenario[]
  active: Scenario
  summaryOf: (s: Scenario) => Summary | undefined
  onSelect: (id: string) => void
  onAdd: () => void
  onDelete: (id: string) => void
  setRules: (f: (r: Rules) => Rules) => void
  setObjective: (o: Objective) => void
  onAllow: (a: string, b: string) => void
  onPick: (edge: string) => void
  onLoad: (id: string) => void
  /** The cable sizes the design on screen lays. */
  used?: number[]
  onDraw: (tray: [string, string]) => void
}

export function AppSidebar({ floor, scenarios, active, summaryOf, onSelect, onAdd, onDelete, setRules, setObjective, onAllow, onPick, onLoad, used, onDraw }: Props) {
  return (
    <Sidebar>
      <SidebarHeader className="box-content h-12 flex-row items-center gap-2.5 border-b px-4 py-0">
        <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"><ZapIcon className="size-3.5" /></span>
        <span className="font-semibold">Cable design</span>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup role="group" aria-label="Scenarios" className="px-2 pt-3 pb-3.5">
          <SidebarGroupLabel>Scenarios</SidebarGroupLabel>
          <SidebarGroupAction aria-label="New scenario" title="New scenario" className="top-4.5 right-3.5" onClick={onAdd}><PlusIcon /></SidebarGroupAction>
          <SidebarGroupContent>
            <SidebarMenu>
              {scenarios.map(s => {
                const sum = summaryOf(s), top = Math.max(...scenarios.map(o => summaryOf(o)?.life ?? 0), 1)
                return (
                  <SidebarMenuItem key={s.id}>
                    <SidebarMenuButton size="lg" isActive={s.id === active.id} aria-current={s.id === active.id || undefined} className="h-auto flex-col items-start gap-0.5 px-2 py-1.5" onClick={() => onSelect(s.id)}>
                      <span className="w-full truncate pr-5 leading-5 font-medium">{s.name}</span>
                      {sum === undefined ? <Skeleton className="mt-1 h-3 w-28" />
                        : <span className="num w-full truncate text-xs font-normal text-muted-foreground">{sum ? `${usd(sum.build)} build · ${usd(sum.life)} lifetime` : 'No feasible design'}</span>}
                      {/* The trade each scenario makes, on one scale: what it costs to build, then what it loses over the years. */}
                      {sum && <span aria-hidden className={`mt-1 flex h-0.5 gap-px ${scenarios.length > 1 ? '-mr-6 w-[calc(100%+1.5rem)]' : 'w-full'}`}>
                        <span className="rounded-full bg-foreground/30 transition-[width] duration-300 ease-out" style={{ width: `${sum.build / top * 100}%` }} />
                        <span className="rounded-full bg-warn/70 transition-[width] duration-300 ease-out" style={{ width: `${(sum.life - sum.build) / top * 100}%` }} />
                      </span>}
                    </SidebarMenuButton>
                    {scenarios.length > 1 && <SidebarMenuAction showOnHover aria-label={`Delete ${s.name}`} className="top-2!" onClick={() => onDelete(s.id)}><XIcon /></SidebarMenuAction>}
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarSeparator className="mx-4 data-horizontal:w-auto" />
        <SidebarGroup role="group" aria-label="Design rules" className="p-4">
          {floor ? <RulesPanel floor={floor} rules={active.rules} setRules={setRules} objective={active.objective} setObjective={setObjective} onAllow={onAllow} onPick={onPick} onLoad={onLoad} used={used} onDraw={onDraw} />
            : <div className="flex flex-col gap-3" aria-busy><Skeleton className="h-8 w-full" /><Skeleton className="h-40 w-full" /></div>}
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  )
}
