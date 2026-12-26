Glob files/dirs: `;`-separated paths or internal URLs (`local://*.md`, `omp://**/*.md`); default workspace root.
`gitignore` and `hidden` default true; ignored dotfiles need `gitignore: false`. A `!glob` entry excludes matching files and folders below the searched paths (`src/**/*.ts;!**/*.test.ts`). Newest-first by directory; dirs end `/`.
{% if eagerDelegation or hasFind %}
{% if hasFind %}Behavior search → `find`.{% endif %}
{% if eagerDelegation %}Multi-round discovery → {% if scoutAvailable %}Task + scout{% else %}Task{% endif %}.{% endif %}
{% endif %}
