# 14. Metodologia Estatística Descritiva — LOTUS AI (Etapa 4)

## 1. Princípio Científico, Elegibilidade Estrita e Separação Obrigatória
Toda a análise estatística descritiva da Etapa 4 é executada no microsserviço Python (`/math_engine/app/statistics/descriptive.py`) e retrata **exclusivamente propriedades observadas nos concursos históricos elegíveis e validados**.

- **Allowlist Estrita de Elegibilidade**: tanto no Node.js quanto no motor Python, entram nos cálculos **somente** concursos com `validation_status` em `{'valid', 'warning', 'rectified'}` e `rule_version_id` não nulo. Registros em `pending_validation`, `rejected`, `invalid` ou `divergent` são estritamente excluídos das estatísticas, do comparador de períodos e da contagem principal de `dataset_versions`, sendo reportados separadamente em `dataset_status_breakdown` e sinalizados com `is_partial_sample = true`.

> **Axioma de Independência**: Em sorteios justos e independentes, frequências passadas, atrasos, somas ou coocorrências observadas não alteram a probabilidade matemática futura de nenhuma dezena.

O sistema nunca exibe pontuações de "números quentes para apostar", previsões determinísticas ou recomendações enganosas.

## 2. Análises Implementadas
1. **Frequências e Teste Qui-Quadrado de Aderência (`/v1/statistics/frequencies`)**:
   - Frequência absoluta ($O_i$), frequência relativa por concurso ($O_i / M$), participação nas bolas sorteadas ($O_i / (M \cdot k)$), valor esperado sob uniformidade ($E = M \cdot k / N$), desvio ($O_i - E$) e resíduo padronizado:
     $$z_i = \frac{O_i - E}{\sqrt{M \cdot p \cdot (1 - p)}}, \quad p = \frac{k}{N}$$
   - **Teste Qui-Quadrado com Correção Hipergeométrica Finita**: como em cada concurso são sorteadas $k$ dezenas **sem reposição** dentro de um universo de tamanho $N$, existe covariância negativa entre dezenas no mesmo sorteio. A estatística de Pearson corrigida aplica o fator $\frac{N - 1}{N - k}$:
     $$\chi^2_{\text{corr}} = \frac{N - 1}{N - k} \sum_{i=1}^{N} \frac{(O_i - E)^2}{E}, \quad \text{gl} = N - 1$$
   - O valor-p é calculado via `scipy.stats.chi2.sf` (ou função gama incompleta regularizada superior $Q(\text{gl}/2, \chi^2/2)$ via série de Taylor / fração contínua de Lentz em stdlib).
   - **Salvaguardas metodológicas exibidas na UI**: verificação explícita da regra de Cochran ($E \ge 5$), nota de comparações múltiplas (referência conservadora de Bonferroni $\alpha_{\text{adj}} = 0.05 / N$) e aviso explícito quando a amostra é vazia ou parcial.

2. **Intervalos e Recência (`/v1/statistics/intervals`)**:
   - Aparições no período, número do último concurso observado, concursos decorridos desde a última aparição no recorte (`contests_since_last_seen`), e estatísticas de espaçamento entre aparições consecutivas (`mean`, `min`, `max`, `median`), além de marcação explícita de dezenas que nunca ocorreram no recorte (`never_appeared_in_period`).

3. **Distribuições Estruturais por Concurso (`/v1/statistics/distributions`)**:
   - **Paridade**: contagem de pares vs. ímpares por concurso.
   - **Soma das dezenas**: média, mediana, mínimo, máximo, desvio padrão populacional, quartis ($Q_{25}, Q_{75}$) e histograma em faixas.
   - **Amplitude**: média, mínimo e máximo de $(\max - \min)$ por concurso.
   - **Faixas (décadas)**, **números consecutivos** (pares adjacentes $x, x+1$ e maior sequência contínua), **terminações (0–9)** comparadas à proporção teórica do universo e **metades (inferior/superior)**.

4. **Coocorrências (`/v1/statistics/cooccurrences`)**:
   - Frequência observada e taxa observada de **pares** e **trincas** (com limite computacional de proteção para modalidades de muitas dezenas), comparadas à probabilidade teórica sob uniformidade:
     $$P(\text{par}) = \frac{\binom{k}{2}}{\binom{N}{2}}, \quad E(\text{par}) = M \cdot P(\text{par})$$
   - Consulta interativa por dezena foco (`focus_number`), exibindo taxa condicional descritiva na amostra e taxa global.

5. **Comparador de Períodos Históricos (`/v1/statistics/compare-periods`)**:
   - Compara de 2 a 4 recortes (`last_10`, `last_25`, `last_50`, `last_100`, `last_500`, `custom_range`, `custom_dates`, `all`), reportando médias, valor-p Qui-Quadrado, deltas de frequência relativa em relação ao período base e aviso metodológico automático quando os tamanhos amostrais forem heterogêneos.
