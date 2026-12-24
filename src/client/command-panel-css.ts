/**
 * Styles of the command panel, shared by its list, its detail and its terminal.
 *
 * One rule decides where a surface is drawn: only the terminal has one, because
 * its content is program output. Everything else is text on the dialog, set
 * apart by spacing and hairlines.
 * @module @xiaoso/dsh-tool-plus/client
 */
export const COMMAND_PANEL_CSS = `
.tpc-dialog.tpc-dialog{width:min(1120px,100%);height:min(760px,100%);padding:0;gap:0}
.tpc-head{flex:none;display:flex;align-items:center;gap:8px;padding:14px 16px 12px 24px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.tpc-title{flex:none;margin:0 auto 0 0;font-size:16px;font-weight:500;line-height:24px;color:var(--dsw-alias-label-primary)}
.tpc-head .tp-confirm{flex:0 1 auto;flex-wrap:nowrap}
.tpc-head .tp-confirmText{flex:0 1 auto}
.tpc-actions{flex:none;display:flex;align-items:center;gap:8px}
.tpc-surface{flex:1;min-height:0;display:grid;grid-template-columns:184px 300px minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.tpc-surface[hidden]{display:none}

.tpc-rail{display:flex;flex-direction:column;gap:12px;min-height:0;padding:12px;border-right:1px solid var(--dsw-alias-border-l2);overflow-y:auto}
.tpc-railGroup{display:flex;flex-direction:column;gap:2px}
.tpc-railTitle{padding:0 12px 2px}
.tpc-railItem,.tpc-addRow{appearance:none;box-sizing:border-box;display:flex;align-items:center;gap:8px;height:32px;padding:0 12px;border:0;border-radius:8px;background:none;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);text-align:left;cursor:pointer;transition:background .12s ease,color .12s ease}
.tpc-railItem:hover,.tpc-addRow:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.tpc-railItem[aria-pressed="true"],.tpc-addRow[data-open="true"]{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary)}
:is(.tpc-railItem,.tpc-addRow,.tpc-termLink,.tpc-chip):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.tpc-count{margin-left:auto;font-size:11px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.tpc-railFoot{margin-top:auto;padding:0 12px}

.tpc-listCol{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dsw-alias-border-l2)}
.tpc-listHead{flex:none;display:flex;align-items:center;gap:8px;padding:12px 12px 8px}
.tpc-listHead .tp-field{flex:1}
.tpc-addRow{flex:none;margin:0 12px 8px}
.tpc-addRow:disabled{opacity:.45;cursor:default}
.tpc-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;border-top:1px solid var(--dsw-alias-border-l1)}
.tpc-list:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.tpc-rows{position:relative;animation:tpc-rows-in .14s ease}
.tpc-line{position:absolute;left:0;right:0;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 24px}
.tpc-row{padding:0 12px;margin:0 12px;border-radius:8px;color:var(--dsw-alias-label-primary);cursor:pointer;transition:background .08s ease}
.tpc-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.tpc-row[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-active)}
.tpc-rowName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.tpc-detail{display:flex;flex-direction:column;min-width:0;min-height:0}
.tpc-detailHead{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:12px 24px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.tpc-who{flex:1 1 200px;min-width:0}
.tpc-nameLine{display:flex;align-items:center;gap:8px;min-width:0}
.tpc-name{min-width:0;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.tpc-path{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tpc-body{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:16px;padding:16px 24px 24px}
/* The body scrolls. Without this a part that clips its own overflow would be
   squeezed to nothing as soon as the content is taller than the dialog. */
.tpc-body>*{flex:none}
.tpc-body>.tpc-detailHead{padding:0;border:0}
.tpc-stack{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.tpc-stack>:is(.tp-field,.tpc-pathRow){width:100%;box-sizing:border-box}
.tpc-label{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.tpc-pathRow{display:flex;align-items:center;gap:8px}
.tpc-pathRow .tp-field{flex:1}
/* A height that is not known in advance: grid rows are the one way to animate it. */
.tpc-collapse{display:grid;grid-template-rows:0fr;transition:grid-template-rows .16s ease}
.tpc-collapse[data-open="true"]{grid-template-rows:1fr}
.tpc-collapse>*{min-height:0;overflow:hidden}
.tpc-collapse .tpc-stack{padding-bottom:16px}
.tpc-facts{display:grid;grid-template-columns:72px minmax(0,1fr);gap:6px 16px;margin:0 0 6px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.tpc-facts dd{margin:0;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.tpc-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px 16px;text-align:center}

.tpc-env{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:0 32px}
.tpc-section{padding:12px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.tpc-section:first-child{padding-top:0;border-top:0}
.tpc-section h4{margin:0 0 4px;font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.tpc-section :is(code,li){overflow-wrap:anywhere}
.tpc-section ol{margin:0;padding-left:28px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.tpc-overrides{display:flex;align-items:center;gap:8px;min-width:0}

.tpc-term{display:flex;flex-direction:column;border-radius:12px;background:var(--dsw-alias-markdown-code-block);overflow:hidden}
.tpc-term>*{padding:8px 12px}
.tpc-term>*+*{border-top:1px solid var(--dsw-alias-border-l1)}
.tpc-termBar,.tpc-termPrompt,.tpc-termChainRow,.tpc-termMeta{display:flex;align-items:center;gap:8px;min-width:0}
.tpc-termBar{flex-wrap:wrap;min-height:36px;box-sizing:border-box}
.tpc-termBar>:last-child:not(:first-child),.tpc-termMeta>:last-child:not(:first-child){margin-left:auto}
.tpc-termTitle{min-width:0;display:flex;align-items:center;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.tpc-termTitle>*{flex:none}
.tpc-termTitle,.tpc-termTitle>*{white-space:nowrap}
.tpc-termBar>.tpc-termTitle:first-child{flex:1 1 0}
.tpc-termTitle code{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tpc-termLink{appearance:none;flex:none;padding:1px 4px;border:0;border-radius:4px;background:none;font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:color .12s ease}
.tpc-termLink:hover{color:var(--dsw-alias-label-primary)}
.tpc-termChain{display:flex;flex-direction:column;gap:6px}
.tpc-termChainRow{align-items:flex-start}
.tpc-termChain code,.tpc-termPre{min-width:0;color:var(--dsw-alias-label-primary);line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere}
.tpc-termPrompt:focus-within{box-shadow:inset 0 -1px var(--dsw-alias-state-business-primary)}
.tpc-termSign{flex:none;color:var(--dsw-alias-label-secondary);user-select:none}
.tpc-termSign b{margin-left:8px;font-weight:500;color:var(--dsw-alias-label-primary)}
.tpc-termInput,.tpc-termStdin textarea{min-width:0;padding:0;border:0;outline:none;background:none;line-height:20px;color:var(--dsw-alias-label-primary)}
.tpc-termInput{flex:1 1 120px}
.tpc-termStdin textarea{box-sizing:border-box;width:100%;resize:vertical}
:is(.tpc-termInput,.tpc-termStdin textarea)::placeholder{color:var(--dsw-alias-label-tertiary)}
/* On the terminal's surface the usual gray fill would vanish, so buttons there go one step darker. */
.tpc-term .tp-button{background:var(--dsw-alias-interactive-bg-hover)}
.tpc-term .tp-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.tpc-chip{appearance:none;padding:1px 8px;border:0;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover);line-height:20px;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background .12s ease,color .12s ease}
.tpc-chip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary)}
.tpc-chip:disabled{opacity:.45;cursor:default}
.tpc-termOut{display:flex;flex-direction:column;gap:8px;min-height:64px}
.tpc-termPre{margin:0;max-height:240px;overflow-y:auto}
.tpc-compare{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
.tpc-compare>*{display:flex;flex-direction:column;gap:6px;min-width:0}
.tpc-compare>*+*{margin-left:12px;padding-left:12px;border-left:1px solid var(--dsw-alias-border-l1)}
.tpc-compare .tpc-termTitle{justify-content:space-between}

@keyframes tpc-rows-in{from{opacity:.55}}
@media (max-width:1000px){.tpc-surface{grid-template-columns:160px clamp(200px,32vw,300px) minmax(0,1fr)}}
@media (max-width:900px){.tpc-env,.tpc-compare{grid-template-columns:minmax(0,1fr)}.tpc-compare>*+*{margin:8px 0 0;padding:8px 0 0;border-left:0;border-top:1px solid var(--dsw-alias-border-l1)}}
@media (prefers-reduced-motion: reduce){.tpc-rows{animation:none}.tpc-railItem,.tpc-addRow,.tpc-row,.tpc-collapse,.tpc-termLink,.tpc-chip{transition:none}}
`
