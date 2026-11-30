# TravelOS — melhorias (spec, 2026-11-30)

Origem: revisão de modernização de 2026-11-28 (items "fazer já" e "a seguir") e problemas reais vistos pelo dono.
Já feito antes desta spec (não repetir): datas em Europe/Lisbon (format.ts), pesquisa global Ctrl+K, design system, CRM, orçamentos, proposta, sessão desatualizada.

## Requisitos
R1. **Deploy seguro.** Antes de reiniciar serviços, o deploy valida o manifest do servidor com o mesmo schema da app; se falhar, aborta sem tocar nos serviços. Antes de migrar, faz um backup. Se o health check falhar depois de reiniciar, volta automaticamente à versão anterior (ref anterior, sem desfazer migrações) e diz-o claramente.
R2. **Ciclo rápido.** `pnpm check:fast` (format:check, lint, typecheck, unit tests) em < 2 min; `pnpm check` continua a ser o gate completo. CI no GitHub corre em jobs paralelos (estáticos+unit, db, build+smoke) com cache do pnpm.
R3. **UI sem servidor.** `pnpm dev:ui` arranca o admin-web com uma API simulada (dados fictícios, os mesmos fixtures dos testes) para ver e desenhar ecrãs sem base de dados.
R4. **Definições da agência.** Ecrã `#/definicoes` para o dono editar nome, email, telefone e site da agência (usados na proposta). Só com `agency.manage_settings`; outros veem só leitura.
R5. **Lead ganha.** Quando o cliente aceita uma proposta, a lead do orçamento fica no estado `WON` ("Ganha") automaticamente; a lista de leads tem o filtro "Ganhas".
R6. **Ecrã "Hoje".** Página inicial com 5 blocos calculados no servidor: propostas a expirar (validade ≤ hoje+3, enviadas), propostas à espera de resposta (enviadas), aceites por converter em viagem, viagens a começar nos próximos 14 dias, saldos a cobrar nos próximos 14 dias (orçamentos aceites com data do saldo ≤ hoje+14). Cada linha abre o registo.
R7. **Dados no ecrã com cache.** Adotar TanStack Query (versão exata fixada) começando pelos ecrãs de leads; regra: nenhum ficheiro de UI > 400 linhas (verificada por teste), começando por partir `leads-view.tsx`.
R8. **Atalhos de teclado.** `g` seguido de `h` Hoje, `c` Clientes, `l` Leads, `o` Orçamentos, `v` Viagens; `?` mostra a lista; ignorados quando o foco está num campo.
R9. **Teste de ponta-a-ponta.** Um teste Playwright com API simulada do fluxo: cliente → lead → orçamento → enviar → abrir link → aceitar; corre no CI como job separado.
R10. **Operação.** Backup noturno copiado para fora do CT200 quando `TRAVELOS_BACKUP_COPY_TO` existe; o serviço de backup falha se a cópia falhar. Drill mensal de restauro automático (restaura o último dump numa base temporária, compara contagens, apaga). Monitor a cada 5 min: health da API, idade do último backup (< 26 h) e disco (< 85 %); em falha envia uma notificação para `TRAVELOS_ALERT_NTFY_URL` (opcional) e regista no journal.

## Regras globais
- Dinheiro em minor units bigint / strings decimais; nunca float.
- Copy em pt-PT; datas via `apps/admin-web/src/format.ts`.
- Dependências novas com versão exata (`verify:pins`).
- Migrações novas nunca editam as aplicadas.
- Nenhuma exposição à internet, DNS/TLS ou credencial nova sem o dono.
- `pnpm check` (EXIT=0) antes de cada commit final de tarefa.
