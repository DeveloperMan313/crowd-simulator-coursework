import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import type { SectionInfo } from '@/lib/sections'

interface SectionPageProps {
  section: SectionInfo
  children?: ReactNode
  workspaceBadge?: ReactNode
}

export function SectionPage({ section, children, workspaceBadge = 'Каркас' }: SectionPageProps) {
  return (
    <div className="mx-auto grid w-full max-w-7xl flex-1 content-start gap-4 p-4 md:grid-cols-[18rem_minmax(0,1fr)] lg:gap-6">
      <aside aria-label={`Сведения о разделе «${section.label}»`}>
        <Card className="gap-4 py-4">
          <CardHeader className="px-4">
            <CardTitle>О разделе</CardTitle>
            <CardDescription>{section.label}</CardDescription>
          </CardHeader>
          <Separator />
          <CardContent className="px-4">
            <ul className="list-disc space-y-2 pl-4 text-sm text-muted-foreground">
              {section.capabilities.map((capability) => (
                <li key={capability}>{capability}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </aside>

      <main className="min-w-0 space-y-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{section.title}</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">{section.description}</p>
        </div>

        <Card className="gap-4 py-5">
          <CardHeader className="px-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Рабочая область</CardTitle>
              <Badge variant="secondary">{workspaceBadge}</Badge>
            </div>
            <CardDescription>{section.workspaceNote}</CardDescription>
          </CardHeader>
          <Separator />
          <CardContent className="px-5">
            {children ?? (
              <p className="text-sm text-muted-foreground">
                Раздел подготовлен как часть каркаса приложения. Функциональность появится на следующих этапах.
              </p>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
