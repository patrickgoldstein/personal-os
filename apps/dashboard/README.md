# Dashboard

Planned local UI. No application implementation yet. Begin with education navigation and a persistent Practice Dojo.

The preview frontend has a light/dark toggle. Shared theme tokens and hand-tuned
shell styles live in `frontend/src/dark.css`. Legacy literal-color overrides are
regenerated with `cd frontend && npm run theme:generate` after changing the source
stylesheets; review the generated diff and check both themes. The book reader
uses its own appearance controls, with night as the initial appearance when the
app is dark. PDF pages retain original colors when that reader option is enabled.
