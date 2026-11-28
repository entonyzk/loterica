# 09. Lista de Dependências — LOTUS AI

## 1. Frontend & PWA (Runtime)
- `react` / `react-dom` (`^19.0.1`) — Biblioteca de interface reativa
- `lucide-react` (`^0.546.0`) — Ícones vetoriais minimalistas
- `motion` (`^12.23.24`) — Animações discretas em propriedades de compositor
- `firebase` (`^13.3.0`) — SDK cliente para autenticação Google/Firebase
- `vite-plugin-pwa` (`^2.0.0`) — Geração automática de Service Worker e Web App Manifest

## 2. Backend & Segurança (Runtime)
- `express` (`^4.21.2`) — Servidor HTTP REST e gateway unificado
- `drizzle-orm` (`^0.45.4`) & `pg` (`^8.23.1`) — ORM type-safe e driver PostgreSQL com pool de conexões
- `firebase-admin` (`^14.5.1`) — Verificação de ID Tokens JWT no servidor
- `zod` (`^4.6.7`) — Validação declarativa de entradas e contratos
- `helmet` (`^8.3.0`) — Cabeçalhos HTTP de proteção
- `cors` (`^2.8.6`) — Controle de origens autorizadas
- `express-rate-limit` (`^8.7.4`) — Mitigação contra abuso de requisições
- `@google/genai` (`^2.4.0`) — SDK oficial servidor para modelos Gemini
- `dotenv` (`^17.2.3`) — Carregamento de variáveis de ambiente locais
- **Módulos Nativos Node.js (`node:zlib`, `node:crypto`)**: utilizados na Etapa 4 pelo parser OOXML `.xlsx` (`server/modules/ingestion/parsers/xlsx-parser.ts`) e cálculo de hashes SHA-256 (`rawContentHash` e checksum de datasets), evitando intencionalmente bibliotecas terceiras com histórico de vulnerabilidades de prototype pollution / ZIP-bomb.

## 3. Desenvolvimento, Build & Testes (DevDependencies)
- `typescript`, `vite`, `@tailwindcss/vite`, `tailwindcss`, `autoprefixer`, `esbuild`
- `tsx` — Executor TypeScript em desenvolvimento
- `drizzle-kit` — Gerenciamento e push de schema PostgreSQL
- `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom` — Testes unitários, UI e integração
- `@types/node`, `@types/express`, `@types/pg`, `@types/cors`, `@types/react`, `@types/react-dom`

## 4. Motor Matemático e Estatístico Python (`/math_engine/requirements.txt`)
- `numpy>=2.1.0` — Álgebra linear, vetores e geradores PRNG auditáveis
- `scipy>=1.14.0` — Distribuições estatísticas (`scipy.stats.chi2.sf`) e testes de aderência
- `pandas>=2.2.0` — Séries temporais e tabulação de grandes volumes históricos
- `fastapi>=0.115.0` & `uvicorn[standard]>=0.32.0` — Exposição REST do motor isolado
- `pydantic>=2.9.0` — Contratos estritos de entrada/saída
- `pytest>=8.3.0` — Testes científicos do motor Python
- *Nota de fallback*: `math_engine/app/statistics/descriptive.py` possui implementação exata da função gama incompleta regularizada superior em stdlib `math` para execução fiel caso `scipy` não esteja instalado em ambientes restritos.

## 5. Empacotamento Android Futuro (Capacitor)
- `@capacitor/core`, `@capacitor/cli`, `@capacitor/android` (documentados em `docs/06_INTEGRACAO_ANDROID.md`)
