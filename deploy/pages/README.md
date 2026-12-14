# CFO pessoal no GitHub Pages

O app abre em `https://SEU_USUARIO.github.io/NOME_DO_REPOSITORIO/`, de qualquer aparelho, sem servidor e sem
custo. Como funciona:

| Peça | Onde | O que faz |
|---|---|---|
| App (HTML e JS) | GitHub Pages | publicado pelo workflow Pages a cada push no `main` |
| Seus dados | arquivo `cfo.enc` no branch `cfo-data` (deste repositório ou de um privado, seção 9) | banco inteiro criptografado (AES-256-GCM, chave derivada da frase-senha com PBKDF2, 600 mil iterações) |
| Sync | workflow Sync, a cada hora | abre o cofre com a frase-senha (secret), lê o MeuPluggy, grava de volta |
| Edições | o próprio navegador | roda o banco na página (PGlite), aplica a edição e grava no repositório com o seu token |

O GitHub Pages é sempre público. Qualquer pessoa pode baixar o `cfo.enc`, mas sem a frase-senha ele
não serve para nada. Por isso a frase-senha precisa ser longa: 5 ou 6 palavras aleatórias (por
exemplo, sorteadas de um dicionário), nada de nome, data ou frase conhecida. O app exige pelo menos
20 caracteres. Quem tiver o arquivo pode tentar adivinhar a frase no próprio computador, sem limite
de tentativas.

O assistente de IA não funciona aqui: o Ollama Cloud não aceita chamadas direto do navegador e o
Pages não tem servidor para guardar a chave. Ele continua funcionando com `npm run start` no seu
computador. Conectar um banco novo também fica só no app local.

## 1. Repositório público só com o código

O Pages grátis exige repositório público. O repositório de desenvolvimento não deve virar público:
o histórico antigo tinha nomes e CPFs de pessoas tiradas de extratos reais nos testes. O caminho é
um repositório público separado, criado vazio, que recebe o código atual num único commit, sem
histórico. O repositório privado continua sendo onde o desenvolvimento acontece.

Para mandar uma versão nova do código privado para o público:

```bash
bash deploy/pages/publish-code.sh git@github.com:SEU_USUARIO/NOME_DO_REPOSITORIO.git
```

O script recusa enviar se encontrar CPF ou CNPJ fora da lista de exemplos conhecidos.

## 2. Secrets do repositório

Settings, Environments, github-pages, Environment secrets, Add secret (o ambiente aparece depois que o Pages é ligado; o workflow Sync roda nele e ele só aceita o branch `main`):

| Nome | Valor |
|---|---|
| `PLUGGY_CLIENT_ID` | o mesmo do seu `.env` |
| `PLUGGY_CLIENT_SECRET` | o mesmo do seu `.env` |
| `PLUGGY_ITEM_IDS` | os ids dos itens do MeuPluggy, separados por vírgula |
| `CFO_PASSPHRASE` | a frase-senha (guarde num gerenciador de senhas; sem ela os dados não abrem) |

Secrets não aparecem nos logs nem para quem vê o repositório.

## 3. Ligar o Pages

Settings, Pages, Build and deployment, Source: GitHub Actions.

## 4. Publicar

O código chega no `main` do repositório público pelo passo 1. Workflows agendados só rodam no
branch padrão, e o push no `main` publica o app (Actions, Pages).

## 5. Primeiros dados

Escolha um:

- **Levar o que já está no seu computador** (histórico, regras, nomes, metas). Na pasta do projeto:

  ```bash
  npm run vault -- export cfo.enc      # pede a mesma frase-senha do secret
  bash deploy/pages/upload.sh cfo.enc https://github.com/SEU_USUARIO/NOME_DO_REPOSITORIO
  rm cfo.enc
  ```

  Ou, sem terminal para a frase-senha: `npm run vault -- backup cfo-backup.json.gz`, abra o app,
  Cofre (com o token do passo 7 já salvo), "Trazer os dados do computador" e escolha o arquivo. O app
  criptografa com a chave do cofre e grava. O arquivo de backup não é criptografado: apague depois.
  Vale também para mais tarde, quando você ajustar algo só no app local e quiser igual no Pages.

- **Começar do zero**: Actions, Sync, Run workflow. A primeira execução lê o último ano de todas as
  contas.

## 6. Abrir

Abra `https://SEU_USUARIO.github.io/NOME_DO_REPOSITORIO/` e digite a frase-senha. "Lembrar neste aparelho"
guarda a chave derivada (não a frase) num formato que o navegador não deixa copiar. No celular,
"Adicionar à tela inicial" instala como app.

## 7. Token para salvar edições

Sem token, o app só consulta. Para gravar categoria, nome, metas, limites, divisões e etiquetas:

1. github.com, Settings, Developer settings, Personal access tokens, Fine-grained tokens, Generate.
2. Repository access: Only select repositories, só o repositório público do app.
3. Permissions: Contents, Read and write; Actions, Read and write (para o botão de atualizar pedir um
   sync na hora).
4. Expiration: o menor prazo que for confortável. Quando vencer, gere outro.
5. No app, botão do cadeado (Cofre), cole o token.

O token fica no aparelho, criptografado com a chave do cofre. Ele dá escrita no repositório inteiro,
então proteja o `main`: Settings, Rules, Rulesets, New branch ruleset, Target: default branch,
marque "Restrict deletions", "Block force pushes" e "Require a pull request before merging". Assim o
token só consegue gravar no `cfo-data`, e mudança de código passa por pull request.

## 8. Notificações no celular

1. No iPhone (iOS 16.4 ou mais novo), abra o app no Safari, Compartilhar, Adicionar à Tela de Início, e
   abra o CFO pelo ícone. Fora do app instalado o iPhone não entrega notificação de site.
2. Com o token do passo 7 salvo: Mais, Notificações, Ativar neste aparelho, e permita.
3. "Enviar teste agora" pede um sync; em 1 a 3 minutos chega "Notificações ligadas".

Quem envia é o próprio sync do Actions, depois de gravar os dados: gastos novos, o resumo da manhã
(no primeiro sync depois das 8h) e alertas (conta de R$ 50 ou mais vencendo em até 2 dias, limite
estourado, saldo abaixo da reserva). O texto vai criptografado para o aparelho; o serviço de push da
Apple só vê o tamanho. A chave que assina os envios é gerada no primeiro uso e fica dentro do cofre,
então não há secret novo para criar. O log público do Actions mostra só quantos avisos saíram.

O GitHub atrasa crons agendados quando está ocupado, às vezes em mais de uma hora, e o MeuPluggy lê os
bancos uma vez por dia: os avisos de gasto chegam com esse atraso.

## 9. Dados num repositório privado (recomendado)

Com o cofre no repositório público, qualquer pessoa pode baixar o `cfo.enc` e tentar adivinhar a
frase-senha no próprio computador. Num repositório privado ninguém além de você consegue baixar.

1. Crie um repositório privado vazio, por exemplo `SEU_USUARIO/cfo-dados`.
2. Crie um token fine-grained (github.com, Settings, Developer settings, Fine-grained tokens) só para
   esse repositório, com Contents: Read and write. No repositório público, em Settings, Environments,
   github-pages, Environment secrets, crie `CFO_DATA_TOKEN` com ele.
3. No repositório público, Settings, Secrets and variables, Actions, aba Variables, crie a variável
   `CFO_DATA_REPO` com `SEU_USUARIO/cfo-dados`.
4. O token do app (seção 7) passa a precisar dos dois repositórios: edite o token e inclua o
   `cfo-dados`, com Contents: Read and write (o Actions: Read and write continua no público).
5. Rode o workflow Pages (para o app saber do repositório novo) e depois o Sync. Na primeira vez o
   Sync leva o cofre e as versões do branch `cfo-data` do público para o privado.
6. Abra o app. Ele pede a frase-senha e o token juntos uma vez neste aparelho; depois abre sozinho.
7. Conferido que o app abre com os dados, apague o branch `cfo-data` do repositório público
   (Code, Branches, lixeira ao lado de `cfo-data`). Cópias antigas que o GitHub ainda guarde por um
   tempo continuam protegidas pela frase-senha; se quiser cortar esse risco também, troque a
   frase-senha (secret `CFO_PASSPHRASE` e `npm run vault -- export` com a nova).

## 10. Versões anteriores

O Sync guarda a primeira versão de cada dia em `history/AAAA-MM-DD.enc`, no mesmo branch, por 30
dias. No app, Cofre, Versões anteriores, Restaurar: antes de restaurar, a versão atual é guardada
como `AAAA-MM-DD-antes-de-restaurar-HHMM.enc`, para a restauração também poder ser desfeita.
Restaurar precisa do token.

## 11. Resumo para o widget do iPhone

A cada sync, depois de gravar o cofre, o workflow publica `resumo.json` no branch `cfo-resumo`
deste repositório, sem criptografia, num commit só (sem histórico). É isso que o widget lê:

```
https://raw.githubusercontent.com/DONO/REPO/cfo-resumo/resumo.json
```

O que vai nele está em `src/widget/summary.ts`: quanto pode gastar hoje, gasto do mês e do mês
passado até o mesmo dia, limites, a próxima conta (nomeada só pelo tipo), os últimos 7 dias, as 4
maiores categorias e quantos itens a revisão da semana tem. Saldo, investimentos, patrimônio,
renda e nomes de pessoas ou lojas nunca entram. Quem souber o endereço consegue ler o arquivo.
Para parar de publicar, apague o branch `cfo-resumo` e tire `SUMMARY_FILE` de `sync.sh`.

## Como as gravações não se atropelam

O branch `cfo-data` guarda um único commit com o `cfo.enc` e a pasta `history/`. O navegador só grava se o arquivo ainda
for o que ele leu; se o sync gravou no meio, ele busca a versão nova, refaz a edição e grava de
novo. O sync faz o mesmo ao contrário (`--force-with-lease`). O branch não acumula histórico, então
o repositório não cresce a cada sync.

## Limites do GitHub para conferir

- Workflows agendados podem atrasar alguns minutos em horários de muito uso.
- Em repositório público, o GitHub desliga os workflows agendados depois de 60 dias sem atividade no
  repositório. Se o Sync parar, Actions, Sync, "Enable workflow".
- O log do Actions é público. O script de sync só escreve contagens (quantos lançamentos novos), nunca
  valores, nomes de bancos ou estabelecimentos.

## Voltar a rodar local

`npm run vault -- import cfo.enc` copia o cofre para o banco local (`data/cfo`). Baixe o arquivo em
`https://github.com/SEU_USUARIO/NOME_DO_REPOSITORIO/raw/cfo-data/cfo.enc`.
