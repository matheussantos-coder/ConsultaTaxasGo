# VS Code isolado por projeto

Cada `.bat` abre uma instância independente do VS Code com isolamento via:

- `--user-data-dir`
- `--extensions-dir`

Consequências do isolamento:

- histórico do Codex separado
- autenticação separada
- IndexedDB/storage separado
- extensões separadas
- configurações separadas
- terminals/sessões separados

Arquivos gerados em `C:\VSCodeProfiles`:

- `nectar\data` e `nectar\exts`
- `vex\data` e `vex\exts`
- `fiscal\data` e `fiscal\exts`

Observações:

- `vex.bat` foi criado com `D:\Projetos\vex` como placeholder porque esse workspace não foi encontrado automaticamente.
- Se quiser isolamento ainda mais forte, dá para repetir a mesma estratégia com VS Code Portable, mas para o problema descrito `--user-data-dir` + `--extensions-dir` já é o ponto principal.
