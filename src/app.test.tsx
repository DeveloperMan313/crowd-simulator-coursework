import { render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import { SECTIONS } from '@/lib/sections'

function renderAt(initialPath: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })

  render(<RouterProvider router={router} />)

  return router
}

describe('маршрутизация приложения', () => {
  it('перенаправляет корневой маршрут / на /maps', async () => {
    const router = renderAt('/')

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/maps')
    })
    expect(await screen.findByRole('heading', { level: 1, name: 'Карты' })).toBeInTheDocument()
  })

  it.each(SECTIONS.map((section) => [section.path, section.label] as const))(
    'открывает страницу %s с активным разделом навигации',
    async (path, label) => {
      const router = renderAt(path)

      expect(await screen.findByRole('heading', { level: 1, name: label })).toBeInTheDocument()
      expect(router.state.location.pathname).toBe(path)

      const nav = screen.getByRole('navigation', { name: 'Основная навигация' })
      const links = within(nav).getAllByRole('link')
      expect(links).toHaveLength(SECTIONS.length)

      const activeLinks = links.filter((link) => link.getAttribute('aria-current') === 'page')
      expect(activeLinks).toHaveLength(1)
      expect(activeLinks[0]).toHaveTextContent(label)
    },
  )

  it.each(SECTIONS.map((section) => [`${section.path}/`, section.label] as const))(
    'сохраняет активный раздел и подсветку при завершающем слеше %s',
    async (path, label) => {
      const router = renderAt(path)

      expect(await screen.findByRole('heading', { level: 1, name: label })).toBeInTheDocument()
      expect(router.state.location.pathname).toBe(path)

      const nav = screen.getByRole('navigation', { name: 'Основная навигация' })
      const links = within(nav).getAllByRole('link')
      expect(links).toHaveLength(SECTIONS.length)

      const activeLinks = links.filter((link) => link.getAttribute('aria-current') === 'page')
      expect(activeLinks).toHaveLength(1)

      const activeLink = activeLinks[0]
      expect(activeLink).toHaveTextContent(label)
      expect(activeLink).toHaveAttribute('data-variant', 'secondary')

      for (const inactiveLink of links.filter((link) => link !== activeLink)) {
        expect(inactiveLink).toHaveAttribute('data-variant', 'ghost')
      }
    },
  )

  it('показывает страницу «Страница не найдена» для неизвестного адреса', async () => {
    const router = renderAt('/unknown-section')

    expect(await screen.findByRole('heading', { level: 1, name: 'Страница не найдена' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/unknown-section')
  })

  it('не отмечает раздел активным на вложенном несуществующем адресе /maps/missing', async () => {
    const router = renderAt('/maps/missing')

    expect(await screen.findByRole('heading', { level: 1, name: 'Страница не найдена' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/maps/missing')

    const nav = screen.getByRole('navigation', { name: 'Основная навигация' })
    const links = within(nav).getAllByRole('link')
    expect(links).toHaveLength(SECTIONS.length)

    const activeLinks = links.filter((link) => link.getAttribute('aria-current') === 'page')
    expect(activeLinks).toHaveLength(0)

    const mapsLink = within(nav).getByRole('link', { name: 'Карты' })
    expect(mapsLink).not.toHaveAttribute('aria-current', 'page')
  })
})
