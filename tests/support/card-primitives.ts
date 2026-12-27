/**
 * Text stand-ins for the host's UI primitives, which ship as a browser-only
 * bundle. Each block prints its data, so a row rendered to static markup can be
 * checked for what it shows. Use with `vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => import(...))`.
 */
import type { ReactNode } from 'react'
import { createElement } from 'react'

const data = (name: string) => (props: Record<string, unknown>): ReactNode => {
  const { labels: _labels, className: _className, ...shown } = props
  return createElement('pre', null, `${name} ${JSON.stringify(shown)}`)
}
const icon = (name: string) => (): ReactNode => `<${name}>`

/** The collapsed head and the body both print: a test wants to see either. */
export const DisclosureRow = (props: { icon?: ReactNode; title?: string; collapsedContent?: ReactNode; headerAccessory?: ReactNode; children?: ReactNode }): ReactNode =>
  createElement('div', null, props.icon, props.title, props.collapsedContent, props.headerAccessory, createElement('section', null, props.children))

export const Tag = (props: { children?: ReactNode }): ReactNode => ['<badge ', props.children, '>']
export const InspectButton = (props: { label: string }): ReactNode => createElement('button', null, props.label)
export const ImageLightbox = (): ReactNode => null
export const CodeBlock = data('code')
export const DiffBlock = data('diff')
export const ReadBlock = data('read')
export const SearchBlock = data('search')
export const TerminalBlock = data('terminal')
export const IconApiOutlineRegular = icon('api')
export const IconBrowseOutlineRegular = icon('browse')
export const IconCheckCircleOutlineRegular = icon('check-circle')
export const IconChevronDownOutlineRegular = icon('chevron')
export const IconCloseOutlineRegular = icon('close')
export const IconEditOutlineRegular = icon('edit')
export const IconFolderCloseRegular = icon('folder')
export const IconLayersOutlineRegular = icon('layers')
export const IconRefreshOutlineRegular = icon('refresh')
export const IconSearchOutlineRegular = icon('search')
export const IconShieldOutlineRegular = icon('shield')
export const IconSparkleRegular = icon('sparkle')
export const IconStopFillRegular = icon('stop')
export const Tooltip = (props: { children?: ReactNode }): ReactNode => props.children
export const IconWarningOutlineRegular = icon('warning')
export const IconWarningTriangleOutlineRegular = icon('warning-triangle')
export const Menu = (): ReactNode => null
export const fileSizeText = (bytes: number): string => `${String(bytes)} bytes`
export const diffTotals = (hunks: Array<{ oldText: string | null; newText: string }>): { added: number; removed: number } => ({
  added: hunks.reduce((sum, hunk) => sum + hunk.newText.split('\n').length, 0),
  removed: hunks.reduce((sum, hunk) => sum + (hunk.oldText?.split('\n').length ?? 0), 0),
})
