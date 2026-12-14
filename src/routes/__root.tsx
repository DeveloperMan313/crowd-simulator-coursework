import { Button } from '@/components/ui/button'
import { SECTIONS } from '@/lib/sections'
import { createRootRoute, Link, Outlet, useRouterState } from '@tanstack/react-router'

function stripTrailingSlash(pathname: string) {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
}

function RootLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const currentPath = stripTrailingSlash(pathname)

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="border-b bg-card">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
          <Link to="/maps" className="text-base font-semibold tracking-tight">
            Симулятор толпы
          </Link>

          <nav aria-label="Основная навигация">
            <ul className="flex flex-wrap items-center gap-1">
              {SECTIONS.map((section) => {
                const isActive = currentPath === section.path

                return (
                  <li key={section.id}>
                    <Button asChild size="sm" variant={isActive ? 'secondary' : 'ghost'}>
                      <Link
                        to={section.path}
                        activeOptions={{ exact: true }}
                        aria-current={isActive ? 'page' : undefined}
                      >
                        {section.label}
                      </Link>
                    </Button>
                  </li>
                )
              })}
            </ul>
          </nav>
        </div>
      </header>

      <Outlet />
    </div>
  )
}

function NotFoundPage() {
  return (
    <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col items-start gap-3 p-4">
      <h1 className="text-2xl font-semibold tracking-tight">Страница не найдена</h1>
      <p className="text-sm text-muted-foreground">Такого раздела нет в приложении.</p>
      <Button asChild>
        <Link to="/maps">Перейти к картам</Link>
      </Button>
    </main>
  )
}

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFoundPage,
})
