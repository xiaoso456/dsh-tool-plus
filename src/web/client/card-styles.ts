/**
 * The tool cards' stylesheet. The host's own primitives bring their styles; this
 * covers only what the cards arrange around them. Theme tokens only.
 * @module @xiaoso/dsh-tool-plus/web/client/card-styles
 */

const CSS = `
.twc-root{display:flex;flex-direction:column;min-width:0}
.twc-leading{flex-shrink:0}
.twc-title{font-weight:400}
.twc-row [data-shimmer-text],.twc-clip,.twc-suffix{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.twc-sep{flex:none;width:2px;height:2px;border-radius:1px;margin:0 8px;background:var(--dsw-alias-label-caption)}
.twc-clip{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.twc-code{font-family:var(--ds-font-family-code);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px)}
.twc-intent{flex-shrink:0;max-width:40%}
.twc-subject{display:inline-flex;flex:0 1 auto;min-width:0}
/* The directories give way first: the file name is what tells two rows apart. */
.twc-directory{flex-shrink:9999}
.twc-link{margin:0;padding:0;border:none;background:none;font:inherit;text-align:left;color:inherit;cursor:pointer;border-radius:4px}
.twc-link .twc-clip{text-decoration:underline dotted;text-decoration-thickness:1px;text-underline-offset:3px}
@media (hover:hover){.twc-link:hover{color:var(--dsw-alias-label-primary)}}
.twc-link:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
/* What failed stays readable; the reason takes the rest, and is whole in the body. */
.twc-root[data-failed] .twc-subject{flex-shrink:0;max-width:45%}
.twc-root[data-failed] .twc-code{font-family:var(--ds-font-family-code);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px)}
.twc-intent{max-width:20%}
.twc-failure{color:var(--dsw-alias-state-error-primary)}
.twc-suffix{display:inline-flex;align-items:center;flex:0 1 auto;min-width:0;white-space:nowrap}
.twc-totals{flex:none;margin-left:10px;white-space:nowrap;font-family:var(--ds-font-family-code);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 2px)}
.twc-added{color:var(--dsw-alias-state-success-primary)}
.twc-removed{color:var(--dsw-alias-state-error-primary)}
.twc-badge{flex:none;margin-left:8px;gap:5px}
.twc-badgeDot{flex:none;width:4px;height:4px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-state-error-primary)}
.twc-badgeDot[data-tone='warning']{background:var(--dsw-alias-state-warn-label)}
.twc-inspect{display:inline-flex;flex:none;margin-left:10px}
.twc-root .twc-inspect>button{margin:0}
.twc-bodyWrap{display:flex;flex-direction:column;min-width:0;padding-bottom:4px}
.twc-body{margin:4px 0 4px 4px;min-width:0}
.twc-text{margin:4px 0 4px 4px;padding:10px 14px;max-height:260px;overflow:auto;border-radius:12px;background:var(--dsw-alias-markdown-code-block);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code);font-size:12px;line-height:18px;white-space:pre-wrap;word-break:break-word}
.twc-root[data-failed] .twc-text{color:var(--dsw-alias-state-error-primary)}
.twc-note{margin:4px 0 4px 4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.twc-body .twc-note{margin-left:0}
.twc-body>:not(.twc-note){margin-block:0}
/* A picture: 240px at most for a lone one, a 64px tile in a gallery, and a
   miniature on the closed row. All three keep their box while loading. */
.twc-gallery{display:flex;flex-wrap:wrap;gap:10px;max-width:100%;margin:4px 0 4px 4px}
.twc-image{display:grid;flex:0 0 auto;place-items:center;box-sizing:border-box;min-width:44px;min-height:44px;padding:0;overflow:hidden;border:0.5px solid var(--dsw-alias-border-l2-darkmode-thin);border-radius:16px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:box-shadow 160ms ease}
.twc-image[data-variant='tile']{width:64px;height:64px}
.twc-image[data-variant='row']{width:20px;height:20px;min-width:20px;min-height:20px;margin-left:8px;border-radius:5px}
.twc-image[data-failed]{background:var(--dsw-alias-interactive-bg-hover-danger)}
@media (hover:hover){.twc-image:hover{box-shadow:var(--dsw-shadow-lv1-blur)}}
.twc-image:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.twc-image img{display:block;width:100%;height:100%;object-fit:cover}
.twc-visuallyHidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
@media (prefers-reduced-motion:reduce){.twc-image{transition:none}}
`

/** Inject the card stylesheet once per page; the loader drops plugin style tags on unload. */
let injected = false
export function injectCardStyles(): void {
  // Non-browser import (SSR, a Node-side test): the flag stays false so a later
  // browser mount still gets the sheet.
  if (injected || typeof document === 'undefined') return
  injected = true
  const id = 'tool-plus-cards'
  if (document.querySelector('style[data-plugin-css="' + id + '"]') !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = '@xiaoso/dsh-tool-plus'
  tag.dataset.pluginCss = id
  tag.textContent = CSS
  document.head.appendChild(tag)
}
