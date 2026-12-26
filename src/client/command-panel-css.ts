/**
 * Styles of the command panel, shared by its list, its detail and its terminal.
 *
 * Three columns run the full height of the dialog: filters, commands, the
 * chosen command. They share one measure, so lines meet across them: a top row
 * of 64px, a foot of 48px, list rows of 32px. The filters stand on a faint tint
 * and the rest is set apart by spacing; only the terminal has a surface of its
 * own, because its content is program output.
 *
 * Type: 16px names the panel and the command, 14px a section, 13px is text and
 * commands, 12px is what explains or counts, 11px is only for tags.
 * @module @xiaoso/dsh-tool-plus/client
 */
export const COMMAND_PANEL_CSS = `
.tpc-dialog.tpc-dialog{--tpc-hover:color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent);--tpc-on:color-mix(in srgb,var(--dsw-alias-label-primary) 11%,transparent);width:min(1120px,100%);height:min(760px,100%);padding:0;gap:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.tpc-dialog *{scrollbar-width:thin;scrollbar-color:var(--tpc-on) transparent}
.tpc-surface{flex:1;min-height:0;display:grid;grid-template-columns:192px 264px minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.tpc-surface[hidden]{display:none}
.tpc-top,.tpc-foot{flex:none;box-sizing:border-box;display:flex;align-items:center;gap:8px}
.tpc-top{height:64px}
.tpc-foot{height:48px;margin-top:auto}
.tpc-title,.tpc-name{min-width:0;margin:0;font-size:16px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.tpc-actions{flex:none;display:flex;align-items:center;gap:8px}
.tpc-top .tp-confirm{flex:0 1 auto;flex-wrap:nowrap}
.tpc-top .tp-confirmText{flex:0 1 auto}

.tpc-item{appearance:none;box-sizing:border-box;width:100%;height:32px;display:flex;align-items:center;gap:8px;padding:0 12px;border:0;border-radius:8px;background:none;font:inherit;color:var(--dsw-alias-label-secondary);text-align:left;cursor:pointer;transition:background .12s ease,color .12s ease}
.tpc-item:hover:not(:disabled){background:var(--tpc-hover);color:var(--dsw-alias-label-primary)}
.tpc-item:is([aria-pressed="true"],[aria-selected="true"],[data-open="true"]){background:var(--tpc-on);color:var(--dsw-alias-label-primary)}
.tpc-item:disabled{opacity:.45;cursor:default}
.tpc-item svg{flex:none}
:is(.tpc-item,.tpc-chip):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.tpc-count{margin-left:auto;font-variant-numeric:tabular-nums}

.tpc-rail{display:flex;flex-direction:column;min-height:0;padding:0 12px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 3%,transparent);overflow-y:auto}
.tpc-rail .tpc-title{padding-left:12px;text-wrap:balance}
.tpc-railGroup{flex:none;display:flex;flex-direction:column;gap:2px}
.tpc-railGroup+.tpc-railGroup{margin-top:20px}
.tpc-railTitle{padding:0 12px 4px}
.tpc-rail .tpc-foot{justify-content:space-between;padding-left:12px;font-variant-numeric:tabular-nums}
.tpc-scanError{display:flex;min-width:0}
.tpc-scanError>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.tpc-listCol{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dsw-alias-border-l1)}
.tpc-listCol>:is(.tpc-top,.tpc-foot){padding:0 12px}
.tpc-listCol>.tpc-foot{border-top:1px solid var(--dsw-alias-border-l1)}
.tpc-search{flex:1;min-width:0;position:relative;display:flex;align-items:center}
.tpc-search svg{position:absolute;left:10px;color:var(--dsw-alias-label-tertiary);pointer-events:none}
.tpc-search .tp-field{width:100%;padding-left:32px}
.tpc-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 12px}
.tpc-list:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.tpc-rows{position:relative;animation:tpc-rows-in .14s ease}
.tpc-rows>*{position:absolute;left:0;right:0}
.tpc-group{box-sizing:border-box;display:flex;align-items:flex-end;padding:0 12px 6px}
/* The heading of the group in view stays at the top, over the rows. An opaque
   layer of its own would get subpixel text, with colour fringes the rest of the
   list does not have; will-change turns that off. */
.tpc-group[data-stuck="true"]{position:sticky;top:0;z-index:1;margin-bottom:-34px;will-change:transform;background:var(--dsw-alias-bg-layer-2)}
.tpc-row{color:var(--dsw-alias-label-primary)}
.tpc-rowName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tpc-rowName.tpc-rowName{font-size:13px}

.tpc-detail{display:flex;flex-direction:column;min-width:0;min-height:0}
.tpc-detail>.tpc-top,.tpc-envTop{padding:0 16px 0 32px;gap:16px}
.tpc-who{flex:1 1 0;min-width:0;display:flex;align-items:baseline;gap:12px}
.tpc-who>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tpc-name{flex:0 1 auto}
.tpc-name.tp-code{font-size:16px}
.tpc-path{flex:0 999 auto;min-width:0}
.tpc-body{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;padding:8px 32px 32px}
/* The body scrolls. Without this a part that clips its own overflow would be
   squeezed to nothing as soon as the content is taller than the dialog. */
.tpc-body>*{flex:none}
.tpc-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px 16px;text-align:center}

/* One label column for everything in the detail, so every value starts at the same place. */
.tpc-formRow{display:grid;grid-template-columns:76px minmax(0,1fr);gap:0 16px;align-items:start}
.tpc-label{padding:6px 0;color:var(--dsw-alias-label-secondary)}
.tpc-value{min-height:32px;min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.tpc-value>:is(code,.tp-hint){min-width:0;overflow-wrap:anywhere}
.tpc-value>.tp-hint{flex:1 1 100%}
.tpc-value>.tp-field{flex:1 1 200px}
.tpc-value>code{color:var(--dsw-alias-label-secondary)}
.tpc-value>code[data-on="true"]{color:var(--dsw-alias-label-primary)}
.tpc-ownPath{padding-bottom:12px}
.tpc-apply{display:flex;align-items:center;gap:16px;min-height:32px;margin-top:8px;padding-left:92px}
.tpc-apply>.tp-hint{flex:1}
.tpc-add{display:flex;flex-direction:column;gap:16px;padding-top:8px}
.tpc-body>.tp-problem{padding-bottom:12px}

.tpc-section{display:flex;flex-direction:column}
.tpc-section[data-fill="true"]{flex:1 0 auto;margin-top:32px}
.tpc-sectionHead{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px}
.tpc-section h4{margin:0 8px 0 0;font-size:14px;font-weight:500;line-height:24px;color:var(--dsw-alias-label-primary)}
.tpc-section :is(code,li){overflow-wrap:anywhere}
.tpc-section ol{margin:0;padding-left:28px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.tpc-env{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:32px;margin-top:32px}
.tpc-env h4{margin-bottom:8px}
.tpc-env>div{display:flex;flex-direction:column;gap:24px}
.tpc-overrides{display:flex;align-items:center;gap:8px;min-width:0}

.tpc-chip{appearance:none;flex:none;display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:0;border-radius:8px;background:var(--tpc-hover);font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background .12s ease,color .12s ease}
.tpc-chip.tp-code{font-family:var(--ds-font-family-code)}
.tpc-chip[data-plain="true"]{background:none}
.tpc-chip:hover:not(:disabled){background:var(--tpc-on);color:var(--dsw-alias-label-primary)}
.tpc-chip[data-plain="true"]:hover:not(:disabled){background:var(--tpc-hover)}
.tpc-chip:disabled{opacity:.45;cursor:default}

.tpc-term{display:flex;flex-direction:column;border-radius:12px;background:var(--dsw-alias-markdown-code-block);overflow:hidden}
.tpc-term .tp-code{font-size:13px}
/* On the terminal's surface the usual gray fill would vanish, so buttons there go one step darker. */
.tpc-term .tp-button{background:var(--dsw-alias-interactive-bg-hover)}
.tpc-term .tp-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
/* The trial run takes whatever height the choice above it leaves. */
[data-fill="true"]>.tpc-term{flex:1 0 260px}
.tpc-prompt{flex:none;display:flex;align-items:flex-start;gap:8px;padding:11px 10px 11px 16px}
.tpc-sign{flex:none;padding:5px 0;line-height:20px;color:var(--dsw-alias-label-secondary);user-select:none;transition:color .12s ease}
/* The caret shows where typing goes; the sign lights up with it. */
.tpc-prompt:focus-within .tpc-sign{color:var(--dsw-alias-label-primary)}
/* A copy of the text gives the line its height, and the field lies over it. */
.tpc-line{flex:1 1 120px;min-width:0;display:grid;max-height:170px;overflow-y:auto}
.tpc-line::after{content:attr(data-value) ' ';visibility:hidden}
.tpc-line::after,.tpc-line textarea{grid-area:1/1;box-sizing:border-box;min-width:0;padding:5px 0;font:inherit;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere}
.tpc-line textarea{width:100%;border:0;outline:none;resize:none;overflow:hidden;background:none;color:var(--dsw-alias-label-primary)}
.tpc-line textarea::placeholder{color:var(--dsw-alias-label-tertiary)}
.tpc-out{flex:1;min-height:0;display:flex;flex-direction:column;border-top:1px solid var(--dsw-alias-border-l1)}
.tpc-out>.tp-hint{margin:auto;padding:16px}
.tpc-out>.tp-problem{margin:0}
.tpc-verdict{flex:none;padding:12px 16px 0}
.tpc-panes{flex:1;min-height:0;display:grid;grid-auto-columns:minmax(0,1fr);grid-auto-flow:column;grid-template-rows:minmax(0,1fr)}
.tpc-pane{display:flex;flex-direction:column;min-width:0;min-height:0;padding:10px 10px 12px 16px}
.tpc-pane+.tpc-pane{border-left:1px solid var(--dsw-alias-border-l1)}
.tpc-paneHead{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;min-height:24px}
.tpc-paneHead .tpc-chip{margin-left:auto}
.tpc-pane pre{flex:1;min-height:0;margin:6px 0 0;overflow-y:auto;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.tpc-section:not([data-fill]) .tpc-pane pre{max-height:240px}

@keyframes tpc-rows-in{from{opacity:.55}}
@media (max-width:1000px){.tpc-surface{grid-template-columns:176px 216px minmax(0,1fr)}.tpc-body{padding:8px 24px 24px}.tpc-detail>.tpc-top,.tpc-envTop{padding-left:24px}}
@media (max-width:900px){.tpc-env{grid-template-columns:minmax(0,1fr)}.tpc-panes{grid-auto-flow:row}.tpc-pane+.tpc-pane{border-left:0;border-top:1px solid var(--dsw-alias-border-l1)}}
@media (prefers-reduced-motion:reduce){.tpc-rows{animation:none}.tpc-item,.tpc-chip{transition:none}}
`
