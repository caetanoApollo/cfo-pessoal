# CFO pessoal

Implementação do blueprint "CFO Pessoal com IA". Monólito TypeScript sobre PostgreSQL, uso pessoal, dados do MeuPluggy.

Regra central: cada real aparece uma única vez no patrimônio. Todo número sai de código determinístico; o LLM só escolhe a função e redige a explicação.

## O que já existe (núcleo do MVP, passos 1 e 4 da ordem interna)

| Módulo | Arquivo | O que faz |
|---|---|---|
| Dinheiro e datas | `src/domain` | Centavos em `bigint`, datas ISO sem fuso |
| Reconciliação | `src/ledger/reconcile.ts` | Classifica `kind`: fatura, transferência, investimento, estorno, despesa, receita. Idempotente, respeita kind fixado |
| Métricas | `src/ledger/metrics.ts` | Despesa líquida e taxa de poupança por competência, patrimônio bruto e líquido |
| Sincronização | `src/ingest/sync.ts` | Upsert por `(conta, external_id)`, marca removida na origem em vez de apagar |
| Cliente Pluggy | `src/ingest/pluggy.ts` | Autenticação, paginação, normalização de sinal |
| Projeção e Livre | `src/engines/projection.ts` | Cenários por percentil de janelas móveis, Livre para decidir |
| Simulador | `src/engines/simulator.ts` | Compra à vista, parcelada e recorrente contra a linha de base |
| Schema | `db/schema.sql` | Tabelas e views (`v_month_totals`, `v_net_worth`), validado em Postgres por teste |
| Sondagem | `scripts/probe.ts` | Baixa o que o MeuPluggy devolve de fato |
| Conector Pluggy | `src/ingest/pluggy.ts`, `src/ingest/job.ts` | Cliente com reautenticação e novas tentativas, sync diário atômico |
| Banco local | `src/db` | PGlite (Postgres embutido) em `data/cfo`; mesma interface de um Postgres gerenciado |
| Cartão | `src/engines/card.ts` | Ciclo aberto e parcelas futuras a partir das transações |
| Servidor | `scripts/serve.ts` | PWA e `/api/ledger`, só em 127.0.0.1 |

## Conectar ao MeuPluggy

O MeuPluggy é gratuito para ler os próprios dados. A conexão com os bancos é feita por você, no navegador; o app só lê.

1. Crie uma conta em [meu.pluggy.ai](https://meu.pluggy.ai) e conecte os bancos e cartões que usa.
2. Crie uma conta em [dashboard.pluggy.ai](https://dashboard.pluggy.ai) e uma aplicação. Ela gera Client ID e Client Secret; o segredo aparece uma vez só.
3. Se a aplicação usa seleção própria de conectores, ligue o MeuPluggy em Customization, Connectors.
4. Preencha o `.env` com as credenciais e suba o app:

```
cp .env.example .env      # PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET; nunca commitar
npm install
npm run build && npm run start   # PWA em http://127.0.0.1:5173
```

5. Com o banco vazio, a tela inicial mostra "Conectar pelo MeuPluggy" (depois, o mesmo botão fica em Contas). Ele abre o Pluggy Connect já no conector MeuPluggy (id 200). Entre com a conta do Meu Pluggy; o item devolvido é relido na API, guardado no banco local e sincronizado na hora.

O caminho antigo continua valendo: copiar o itemId em Applications, sua aplicação, Demo, Connected Items, e pôr em `PLUGGY_ITEM_IDS`. Os dois se somam. A listagem de itens pela API (`GET /v2/items`) não existe para contas Meu Pluggy, por isso o app guarda a lista.

```
npm run sync              # lê tudo e grava em data/cfo (fora do git); não rode com o start aberto
npm run config -- reserva 10000
npm run report            # Livre, meses, cartões e recorrências no terminal
npm run probe             # opcional, usa PLUGGY_ITEM_IDS: JSON bruto de cada banco
```

Premissa não confirmada: cada banco do Meu Pluggy vira um item, mas o widget devolve um item no `onSuccess`. Se você autorizou vários bancos e só um apareceu, os outros chegam pelo webhook `item/created` ou pelo `PLUGGY_ITEM_IDS`.

A autorização do Meu Pluggy para a aplicação dura um ano. O sync avisa 30 dias antes; para renovar, conecte de novo pelo botão (itens do Meu Pluggy não aceitam atualização manual) e confira se o itemId mudou.

### Levar as decisões para outra máquina

Reserva, salário, receitas avulsas, tipos fixados, regras e gastos pontuais ficam no banco local. Para levá-los:

```
npm run decisoes -- exportar decisoes.json   # na máquina de origem
npm run sync                                  # na máquina nova, primeiro
npm run decisoes -- importar decisoes.json
```

As transações não vão no arquivo; vêm do MeuPluggy pelo sync. O arquivo tem descrições do extrato: não commite.

### Rotas do servidor local

| Rota | O que faz | Proteção |
| --- | --- | --- |
| `GET /api/ledger` | Dados para a PWA | Só escuta em 127.0.0.1 |
| `POST /api/connect-token` | Connect Token de 30 minutos, com `clientUserId` opaco | Host na lista, Origin do próprio app e corpo JSON (barra outro site aberto no navegador e DNS rebinding) |
| `GET /api/events` | Avisos ao vivo (Server-Sent Events): início e fim de sincronização, ledger alterado. A tela recarrega sozinha | Só escuta em 127.0.0.1; o evento não carrega dados, só o aviso |
| `POST /api/sync` | Busca dados novos agora (botão de atualizar no topo) | Host na lista, Origin do próprio app e corpo JSON |
| `POST /api/items` | Guarda o item do Pluggy Connect e sincroniza | Igual, e o item é relido com a chave da aplicação: item de outra aplicação volta 404 e não entra |
| `POST /webhooks/pluggy` | Em porta separada (`WEBHOOK_PORT`) | Assinatura HMAC (`PLUGGY_WEBHOOK_SECRET`), 5 minutos de tolerância, `clientId` conferido, `eventId` deduplicado, item relido na API |

Para usar o app pelo Tailscale com outro nome, ponha o nome em `CFO_ALLOWED_HOSTS`.

### Atualização automática

O servidor pergunta à Pluggy por dados novos ao iniciar e depois a cada `AUTO_SYNC_HOURS` horas (padrão 3; `0` desliga). Quando algo muda, toda tela aberta (computador e celular) recarrega sozinha e mostra um aviso com o que chegou. O botão de atualizar no topo faz a mesma busca na hora.

Limite que não depende do app: o MeuPluggy lê os bancos uma vez por dia, em horário dele, e não aceita leitura forçada. Uma compra feita agora aparece depois da próxima leitura do MeuPluggy, nunca em minutos. A busca a cada 3 horas pega essa leitura no máximo 3 horas depois; o webhook abaixo reduz isso para poucos segundos, mas só vale a pena se o computador ficar ligado com um túnel.

### Webhook (opcional)

A Pluggy só entrega webhook em URL pública HTTPS, e não entrega em domínio que resolve para IP privado; 127.0.0.1 e o IP do Tailscale (100.x) não servem. Sem webhook o app funciona igual, com `npm run sync` diário. Para ligar:

1. Em Applications, sua aplicação, Webhooks: Generate signing secret. Guarde em `PLUGGY_WEBHOOK_SECRET`.
2. Defina `WEBHOOK_PORT` (por exemplo 8787). O servidor abre essa porta só com `POST /webhooks/pluggy`.
3. Exponha só essa porta por um túnel HTTPS (Tailscale Funnel ou Cloudflare Tunnel) e cadastre a URL no dashboard, evento `all`.

O handler responde 200 antes de processar (a Pluggy espera 2xx em até 10 segundos e reenvia em 15 minutos e 2 horas), 401 para assinatura inválida (não é reenviado) e trata `item/created`, `item/updated` e `item/error` relendo o item e sincronizando, uma sincronização por vez. `transactions/created`, `transactions/updated` e `transactions/deleted` também disparam a leitura; eventos que chegam juntos em até 10 segundos viram uma leitura só. `item/deleted` tira o item da lista e mantém o histórico.

Com o servidor rodando, não é preciso rodar `npm run sync`: a atualização automática cuida disso. Sem o servidor, rode `npm run sync` uma vez por dia. O MeuPluggy atualiza os bancos uma vez por dia e não aceita atualização forçada pela API; o app avisa quando os dados passam de 48 horas.

### O que o sync faz e o que ele protege

| Situação | Comportamento |
|---|---|
| Primeira execução | Lê 365 dias; depois relê só os últimos 45 dias antes do último lançamento conhecido |
| Transação `PENDING` | Ignorada por padrão (pode reaparecer como `POSTED` com outro ID); `CFO_INCLUDE_PENDING=1` muda isso |
| Data e hora em UTC | Convertidas para o dia em São Paulo; meia-noite UTC exata é tratada como data pura |
| Transação que some da origem | Marcada como removida, nunca apagada; volta se reaparecer |
| Leitura vazia de uma conta que tinha lançamentos | Remoções ignoradas e aviso |
| Conexão diferente de `UPDATED` | Dados lidos, nenhuma remoção marcada, aviso |
| Erro 429 ou 5xx | Até 4 novas tentativas com espera crescente |
| Chave de API expirada (401) | Nova autenticação e repetição |
| Falha num item | Só aquele item é descartado; a gravação dos outros é atômica |
| Categoria e kind fixados por você | Nunca sobrescritos |

### Premissas que só o dado real confirma

- O saldo da Pluggy para cartão vem como dívida positiva. O `npm run sync` imprime a dívida informada ao lado das faturas em aberto para você conferir com o app do banco.
- O ciclo aberto do cartão é calculado pelas transações depois do último fechamento, e as parcelas futuras pela última parcela vista de cada compra. O saldo do emissor serve só de conferência, porque pode ou não incluir parcelas futuras.
- Investimentos entram como uma conta por banco com a soma das posições ativas. Rentabilidade exige operações e fica para a V2.
- Empréstimos ainda não são lidos; cadastre como passivo manual.

## Decisões de modelagem que valem registro

- Sinal único: negativo reduz o valor da conta. Em cartão, compra é negativa e pagamento é positivo.
- Livre para decidir = menor saldo projetado no horizonte menos a reserva, com gasto variável no P80 e só receitas certas. Sem receita no horizonte, reduz a saldo − reserva − obrigações − variável.
- Gasto variável usa percentil de somas de janelas móveis do tamanho do horizonte. Percentil diário vezes dias superestima. Com menos de 15 janelas cai para a média e sinaliza `mean_fallback`; com menos de 14 dias de histórico o motor recusa calcular.
- Pareamento de transferência exige melhor escolha mútua e única. Empate vai para `ambiguities` e fica sem par, para revisão no fechamento semanal.
- Pagamento de empréstimo entre contas próprias vira `transfer_internal`. Isso tira o principal e os juros da despesa; se quiser os juros como despesa, é regra a decidir quando houver dado real.

## Premissas ainda não verificadas

A normalização assume que a Pluggy marca saída de cartão como `DEBIT`. O script de sondagem existe para confirmar isso, junto com: investimentos da Sicredi, parcelas futuras nas faturas, qualidade da categoria e estabilidade dos IDs entre dias.

## Próximos passos, em ordem

1. Conectar os bancos reais e conferir as premissas acima com `npm run sync` e `npm run report`.
2. Categorização por regras e correção rápida na tela de transações, gravando em `categorization_rule` e `audit_log`.
3. Confirmação de recorrências e resolução de pares ambíguos pela PWA, hoje só pelo terminal.
4. V2: assistente com tool use (Haiku primeiro, Sonnet se as respostas ficarem fracas), orçamento, investimentos.

## Divisão de modelos no desenvolvimento

Arquitetura, ledger, reconciliação, projeção e simulador pedem o modelo mais forte, porque um erro sutil contamina todos os números. Telas, CRUD e testes de rotina cabem no Sonnet. O assistente dentro do app só escolhe função e escreve texto sobre JSON pronto.
