# CFO pessoal num servidor

Depois destes passos o app abre em `https://seu-endereco`, de qualquer lugar, pedindo senha. O
servidor sincroniza com o MeuPluggy sozinho a cada 3 horas, sem depender do seu computador ligado.

O que roda na VM:

| Peça | Para quê |
|---|---|
| `app` (Dockerfile) | servidor do CFO, PWA, banco PGlite em `./data/cfo` |
| `caddy` | HTTPS com certificado automático (Let's Encrypt), única porta aberta |
| `ollama` (opcional) | LLM local; só em VM com bastante memória |

O app usa perto de 450 MB de memória e precisa de disco que não se apague (o banco é um arquivo).
Por isso serviços que "dormem" ou não guardam disco no plano grátis (Render, Koyeb) não servem.

## 1. Criar a VM

### Oracle Cloud, região Vinhedo (recomendado)

A Ampere A1 do plano Always Free dá até 4 OCPUs e 24 GB de memória no total. Com isso cabe o app e,
se quiser, um Ollama rodando na própria VM (seção 8).

1. Em cloud.oracle.com, menu Compute, Instances, Create instance.
2. Image and shape:
   - Image: Canonical Ubuntu 24.04 (a versão aarch64 aparece sozinha ao escolher a shape ARM).
   - Shape: Ampere, `VM.Standard.A1.Flex`. Para só o app: 1 OCPU e 6 GB. Com Ollama na VM: 4 OCPUs e
     24 GB. Confira o selo "Always Free-eligible" antes de seguir.
3. Networking: deixe criar a VCN nova com subnet pública e marque "Assign a public IPv4 address".
4. Add SSH keys: "Generate a key pair for me" e baixe a chave privada (`.key`). Sem ela não há
   como entrar depois.
5. Boot volume: o padrão (cerca de 47 GB) está dentro do grátis.
6. Create. Se aparecer "Out of capacity", tente de novo mais tarde ou com menos OCPUs; Vinhedo
   tem um único domínio de disponibilidade, então trocar de domínio não resolve.
7. Liberar as portas: na página da instância, clique na subnet, depois na Security List padrão,
   Add Ingress Rules: origem `0.0.0.0/0`, TCP, porta de destino `80`; repita para `443`. O
   firewall interno da imagem Ubuntu da Oracle o script do passo 4 abre sozinho.

Entrar na VM (o usuário das imagens Ubuntu é `ubuntu`):

```bash
chmod 600 ~/Downloads/ssh-key-*.key
ssh -i ~/Downloads/ssh-key-*.key ubuntu@IP_PUBLICO
```

Se o SSH do seu computador não conectar, o próprio console tem um terminal no navegador: ícone
"Cloud Shell" no topo, e de lá o mesmo comando `ssh` com a chave enviada pelo menu do Cloud Shell
(Upload).

Dois cuidados do plano grátis, para conferir na página "Always Free Resources" da Oracle porque as
regras mudam:

- Recursos grátis só existem na região de origem da conta (a escolhida no cadastro).
- A Oracle pode desligar instâncias grátis que passam 7 dias quase paradas. Este app fica ocioso a
  maior parte do tempo. Se a VM for desligada, ligue de novo no console (os dados ficam no disco).
  Converter a conta para Pay As You Go remove essa regra e continua sem cobrança enquanto você ficar
  dentro dos limites Always Free; crie um alerta de orçamento em Billing se fizer isso.

### Outras opções

| Opção | Custo | Cartão | Observação |
|---|---|---|---|
| Azure for Students | crédito de US$ 100 e VM B1s grátis | não, com e-mail da faculdade | 1 GB de memória; não cabe Ollama local |
| Google Cloud e2-micro | VM grátis só em 3 regiões dos EUA | sim | IPv4 público pode ser cobrado; disco "standard" |
| Seu computador com Tailscale | zero | não | só funciona com o computador ligado; rode `npm run start` e coloque o nome do Tailscale em `CFO_ALLOWED_HOSTS` |

## 2. Endereço com HTTPS

O certificado precisa de um nome que aponte para o IP público da VM. O DuckDNS dá um subdomínio
grátis: entre em duckdns.org, crie `algumacoisa.duckdns.org` e coloque o IP público da VM. Com
domínio próprio, crie um registro A. Na Azure, o DNS name label do IP público já serve.

## 3. Portas

Só 80 e 443 (TCP) abertas para a internet, além da 22 para o SSH. O app em si não abre porta
nenhuma; quem atende é o Caddy.

## 4. Instalar

O repositório é privado, então o `git clone` pede usuário e senha. A senha é um token do GitHub:
github.com, Settings, Developer settings, Fine-grained tokens, acesso só a este repositório com
permissão "Contents: Read-only". Cole o token quando o git pedir a senha.

```bash
ssh -i SUA_CHAVE ubuntu@IP_DA_VM
git clone https://github.com/SEU_USUARIO/SEU_REPOSITORIO.git
cd SEU_REPOSITORIO
sudo bash deploy/vm/install.sh
```

O instalador prepara a VM (Docker, swap, firewall interno da Oracle, atualizações de segurança,
backup diário) e pergunta o endereço, as credenciais da Pluggy, a senha do app e o tipo de
assistente. Depois constrói, sobe com HTTPS e, na opção local, baixa o modelo do Ollama e cria o
modelo `cfo`. As seções 6 e 7 abaixo descrevem o mesmo processo à mão.

## 5. Levar seus dados (opcional, mas recomendado)

Sem isso o servidor começa do zero e lê os últimos 12 meses na primeira sincronização. Para levar
o histórico, suas regras, metas e nomes: pare o servidor no seu computador e copie a pasta.

```bash
# no seu computador, dentro do projeto
scp -r data/cfo SEU_USUARIO@IP_DA_VM:~/Finance/data/
# na VM
sudo chown -R 1000:1000 ~/Finance/data/cfo
```

## 6. Configurar

```bash
cp deploy/.env.server.example .env
chmod 600 .env
nano .env
```

- `CFO_DOMAIN`: o endereço do passo 2.
- `PLUGGY_*`: os mesmos do `.env` do seu computador.
- Senha: gere o hash e o segredo de sessão e cole no `.env`:

  ```bash
  docker compose build app
  docker compose run --rm -it app npx tsx scripts/password.ts
  ```

- Assistente: veja a seção 8.

## 7. Subir

```bash
docker compose up -d --build
docker compose logs -f app      # deve mostrar "CFO pessoal em http://0.0.0.0:5173 (com senha)"
```

Abra `https://seu-endereco`. No celular, "Adicionar à tela inicial" instala como app.

Atualizar depois de um `git push`:

```bash
git pull && docker compose up -d --build
```

## 8. Assistente de IA (Ollama)

O assistente fala com o Ollama de dois jeitos. Nos dois, ele consulta seus lançamentos por conta
própria quando a pergunta pede (ver "O que ele acessa" abaixo).

| Jeito | Custo | Dados | Qualidade e velocidade |
|---|---|---|---|
| Ollama Cloud (padrão) | por uso; exige créditos ou plano em ollama.com | saem para o Ollama, que declara não guardar nem treinar com prompts | modelos grandes (gpt-oss:120b), respostas rápidas |
| Ollama na VM | grátis | não saem da VM | modelos de 8 bilhões de parâmetros em CPU: mais lentos e erram mais em análises longas |

### Ollama Cloud

1. Em ollama.com, Settings, Keys: crie uma chave.
2. Em ollama.com/plans: adicione créditos ou assine. Sem isso a API responde "Add usage credits".
3. No `.env` do servidor: `AI_API_KEY=...`. Só isso: o endereço (`https://ollama.com/v1`) e o
   modelo (`gpt-oss:120b`) são o padrão. Para outro modelo, `AI_MODEL` com o nome exato da página
   de modelos do Ollama.
4. `docker compose up -d app`.

### Ollama na VM (Ampere com 24 GB)

```bash
docker compose --profile ollama up -d
docker compose exec ollama ollama pull qwen3:8b
docker compose exec ollama ollama create cfo -f /modelfiles/Modelfile
# no .env: AI_BASE_URL=http://ollama:11434/v1, AI_MODEL=cfo, AI_API_KEY vazio
docker compose up -d app
```

O `deploy/ollama/Modelfile` aumenta o contexto do modelo. Sem ele, o padrão do Ollama corta as
instruções e o resultado das consultas, e o assistente responde sem os dados.

### Sobre "treinar" o modelo

Não há treino (fine-tuning) do modelo com os seus dados, e não precisa. O que deixa o assistente
bom em análise é:

- instruções de como analisar (comparar com a média, apontar concentração, tendência e pontos fora
  da curva, separar fato de opinião), com exemplos de resposta, em `src/server/assistant.ts`;
- ferramentas que fazem as contas no banco, em centavos, com as mesmas regras das telas
  (`src/server/aiTools.ts`). O modelo escolhe a consulta e interpreta; não soma centenas de linhas
  de cabeça.

Treinar de verdade exigiria GPU, um conjunto de exemplos rotulados e refazer o treino a cada mês
de dados novos, para um ganho menor do que consultar o banco na hora.

### O que ele acessa

Junto com cada pergunta vai um resumo (patrimônio, meses, categorias, metas, carteira). Quando a
pergunta pede detalhe, o modelo chama uma destas consultas, e o resultado vai para o provedor:

| Consulta | Devolve |
|---|---|
| `buscar_transacoes` | lançamentos de um período, com filtros: data, nome tratado do lugar, valor, categoria, conta, parcela, etiquetas |
| `resumo_por` | soma de gastos ou receitas por categoria, lugar, mês, conta ou etiqueta |
| `serie_mensal` | receita, gasto, sobra e taxa de poupança por mês |
| `carteira` | cada aplicação com saldo, valor aplicado, rendimento, taxa e vencimento |
| `assinaturas` | recorrências, valor mensal e aumentos |

Não saem CPF, número de conta, ids da Pluggy nem a descrição bruta do extrato (que pode trazer
nome completo e documento de quem recebeu um Pix). A tela mostra "Consultando transações", "Somando
gastos" etc. enquanto ele consulta.

O assistente busca Selic, CDI e IPCA na BrasilAPI (dados do Banco Central) a cada 6 horas, para
comparar rentabilidade com a taxa atual em vez da que o modelo lembra.

## 9. Webhook da Pluggy (opcional)

Com o servidor público, o webhook ganha um endereço HTTPS sem túnel: cadastre
`https://seu-endereco/webhooks/pluggy` no dashboard da Pluggy e coloque o segredo `whsec_...` em
`PLUGGY_WEBHOOK_SECRET`. Sem isso, a sincronização a cada 3 horas continua funcionando.

## Segurança

- O app recusa subir exposto na rede sem senha (`CFO_PASSWORD_HASH`).
- Senha com hash scrypt; sessão em cookie assinado, HttpOnly, SameSite=Strict e Secure.
- 5 senhas erradas em 15 minutos bloqueiam o IP até a janela passar. As tentativas aparecem em
  `docker compose logs app`.
- Só o Caddy escuta na internet. O `.env` com as chaves fica só na VM, com permissão 600.
- Backups diários em `./backups` (14 dias). Copie de vez em quando para fora da VM:
  `scp SEU_USUARIO@IP_DA_VM:~/Finance/backups/cfo-*.tar.gz .`

Opção mais fechada: em vez de abrir 80 e 443, instale o Tailscale na VM e no celular e acesse só
pela rede privada (`CFO_ALLOWED_HOSTS` com o nome do Tailscale). Ninguém de fora sequer vê a
tela de login.
