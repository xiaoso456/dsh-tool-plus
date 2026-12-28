/**
 * Tool-plus settings surface, browser half: one settings page over the
 * `tool-plus` namespace, shown in the Settings panel (`settings.section`) and
 * on this plugin's page in the plugin manager (`plugins.bundle.config`).
 *
 * Both registrations go through `configForms.whileServed([ns], ...)`, so a
 * deployment whose Host does not serve the namespace shows no trace of them,
 * and both read the one form `configForms.get(ns)` returns for it.
 *
 * @module @xiaoso/dsh-tool-plus/client
 */

// Type-only: pulls the settings SlotMap declarations (`settings.section`) and
// the `ctx.configForms` Context merge.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the `ctx.locale` Context merge (dictionary registration).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { Context } from '@deepseek-ai/cordis'
import { ToolPlusBundleConfig, ToolPlusSection, type ToolPlusSettingsInjected } from './ToolPlusSection.tsx'
import type { ToolSettingsValue } from './forms.ts'
import { en, zh, type BashPlusLocaleKey } from './locales.ts'
import { registerToolCards } from '../web/client/registerToolCards.ts'

/** Merge this plugin's namespace into the slot locale table (official pattern). */
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** This plugin's own settings-card copy. */
    'tool-plus': BashPlusLocaleKey
  }
}

/**
 * Settings namespace of this plugin, spelled here because a client package
 * must not depend on a Host package — official convention: the browser half
 * spells the same value the Host plugin registers (src/config/settings.ts).
 */
export const BASH_PLUS_CLIENT_NS = 'tool-plus'

/** This package's name: the plugin page looks a bundle's configuration up by it. */
const PACKAGE_NAME = '@xiaoso/dsh-tool-plus'

/** Locale dictionary namespace of this package's page copy. */
const BASH_PLUS_LOCALE_NS = 'tool-plus' as const

/** Required services (cordis fiber inject): slots + locale + the shared configuration forms. */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Mount the tool-plus settings page in both places, and the tool cards.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: Context): void {
  // Dictionary registration rides the caller's fiber; the page registration
  // declares the same locale namespace, so the renderer re-renders it on a
  // locale switch (LocaleFace revision bump).
  ctx.effect(() => ctx.locale.register(BASH_PLUS_LOCALE_NS, { zh, en }), 'tool-plus: page dictionaries')

  // The page's own view over the plugin's namespace: `configForms.get` returns
  // one shared form instance per namespace, so the page and the tool cards read
  // one document.
  const form = ctx.configForms.get<ToolSettingsValue>(BASH_PLUS_CLIENT_NS)

  // Tool cards: this plugin draws its own rows for the tools it registers —
  // shadowing the shipped rows where the composition has one, additive for the
  // AST tools — and keeps them in step with the `webCards` switch.
  registerToolCards(ctx)

  const injected = (): ToolPlusSettingsInjected => ({
    form,
    language: () => {
      const { active, locales } = ctx.locale.getSnapshot()
      return locales.find(({ id }) => id === active) ?? { id: active, label: active }
    },
  })

  // The Settings navigation page, right after the official Plugins section (order 16).
  //
  // Registered from the root context: the host attributes a page to the package
  // whose context registered it, and gives that package's component row on the
  // plugin page a link to it. The settings are already on that page, so the link
  // would only open them a second time; a page without a package is listed in
  // Settings alone. Unloading this plugin still removes it, through this effect.
  const { slots: appSlots } = ctx[Context.root]
  ctx.effect(() => ctx.configForms.whileServed([BASH_PLUS_CLIENT_NS], () => appSlots.inject('settings.section', () => appSlots.register({
    name: 'settings.section',
    id: 'tool-plus',
    order: 16,
    label: () => ctx.locale.bind(BASH_PLUS_LOCALE_NS)('nav'),
    locale: BASH_PLUS_LOCALE_NS,
    inject: injected,
  }, ToolPlusSection))), 'tool-plus: settings page')

  // The 设置 tab of this plugin's page in the plugin manager.
  ctx.effect(() => ctx.configForms.whileServed([BASH_PLUS_CLIENT_NS], () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: PACKAGE_NAME,
    locale: BASH_PLUS_LOCALE_NS,
    inject: injected,
  }, ToolPlusBundleConfig))), 'tool-plus: plugin page settings')
}
