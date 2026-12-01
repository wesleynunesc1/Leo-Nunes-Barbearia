# Léo Nunes Barbearia — Auditoria Completa do Fluxo de Agendamento

> **Escopo:** Auditoria estritamente documental e read-only do fluxo de agendamento online (modal de 5 etapas, APIs, sincronização Wix Bookings e fallback local). Nenhuma alteração foi realizada no código-fonte, configurações, banco de dados ou cadastros do Wix. Nenhuma reserva real foi criada.

---

## Classificação das Fontes de Evidência

Para rastreabilidade total, todas as constatações deste relatório distinguem sua origem:

| Fonte | O que foi verificado |
|---|---|
| **Confirmado no código** | Leitura integral de `src/context/BookingContext.tsx`, `src/context/AuthContext.tsx`, `src/data/barbers.ts`, `src/types/booking.ts`, `src/components/BookingModal/*`, `src/components/ServiceList.tsx`, `src/components/ServiceCard.tsx`, `src/components/BarberCard.tsx`, `src/components/TeamCarousel.tsx`, `src/components/BookingTriggerButton.tsx`, `src/components/Chatbot/ChatbotWidget.tsx`, `src/app/agendar/**`, `src/app/api/bookings/**`, `src/lib/wixDynamicSync.ts`, `src/lib/wixAvailability.ts`, `src/lib/wixClient.ts`, `src/lib/wixAuth.ts`, `src/lib/wixLocation.ts`, `src/lib/bookingStore.ts` e `src/lib/admin/source.ts`. |
| **Confirmado em execução local** | Execução do servidor `next dev` em `http://localhost:3000` com consultas HTTP GET read-only em `/api/bookings/services`, `/api/bookings/test-connection` e `/api/bookings/slots` (datas `2026-12-02` e `2026-12-06`, single e multi-serviço). |
| **Confirmado no Wix (leitura)** | Resposta ao vivo da API oficial `@wix/bookings` (`services.queryServices`, `resources.queryResources`, `staffMembers.queryStaffMembers`, `availabilityTimeSlots`, `multiServiceAvailabilityTimeSlots`, `extendedBookings`) usando as credenciais configuradas no ambiente local (sem expor tokens ou dados de clientes). |
| **Não foi possível verificar** | Renderização visual real em navegador (capturas de tela desktop/mobile e interação DOM no modal) porque o Chrome com depuração remota (`chrome_devtools` MCP / `DevToolsActivePort`) não estava ativo no ambiente. O comportamento de submissão real na Etapa 5 (`POST /api/bookings/create`) também não foi executado para não criar reservas reais no Wix (visto que `ENABLE_REAL_WIX_BOOKINGS` está ativo no `.env.local`). |

---

## 1. Resumo da Arquitetura Atual

O agendamento online é centralizado globalmente em `src/components/Providers.tsx`, que monta `AuthProvider`, `BookingProvider`, `BookingModal`, `BookingAuthModal` e `ChatbotWidget`.

```text
[Botão "Agendar" / Card Barbeiro / Card Serviço]
                     │
                     ▼
        BookingContext.openBooking(options)
                     │
          ┌──────────┴──────────┐
          │ !member (sem login) │ member autenticado (Wix Members)
          ▼                     ▼
  BookingAuthModal         BookingModal (5 etapas)
 (Login Google/Email)           │
          │                     ├─► Etapa 1: Step1Barber        ──► GET /api/bookings/services
          └─► retoma fluxo ─────├─► Etapa 2: Step2Service       ──► GET /api/bookings/services?barberId=...
                                ├─► Etapa 3: Step3Date          ──► Calendário local (America/Fortaleza)
                                ├─► Etapa 4: Step4Time          ──► GET /api/bookings/slots
                                └─► Etapa 5: Step5Confirm       ──► POST /api/bookings/create
                                                                       │
                                                       ┌───────────────┴───────────────┐
                                                       │ 1 serviço                     │ 2 a 5 serviços
                                                       ▼                               ▼
                                           wixClient.bookings              wixClient.bookings
                                             .createBooking               .createMultiServiceBooking
```

### Pré-requisito de Autenticação (Pré-Etapa 1)
* **Confirmado no código:** Em `src/context/BookingContext.tsx` (`openBooking`, linhas 179–196), **nenhum visitante deslogado consegue abrir o `BookingModal`**. Caso `!member`, o sistema salva eventuais opções pré-selecionadas (`barberSlug`, `serviceId`, `serviceIds`) em `sessionStorage` (`leo_pending_booking_options`) e abre o `BookingAuthModal` (`src/components/BookingModal/BookingAuthModal.tsx`), exigindo login ou cadastro no **Wix Members** (Google OAuth ou e-mail/senha).
* No backend, `POST /api/bookings/create` também valida o cookie `wix_member_tokens` e retorna `HTTP 401` (`AUTH_ERROR`) caso não haja membro autenticado.

### Pontos de Entrada para o Modal
1. **Sem pré-seleção** (`Hero`, `ModulesServicesSection`, botão principal de `/agendar`): abre na **Etapa 1 (Barbeiro)**.
2. **Com barbeiro pré-selecionado** (`TeamCarousel`, `BarberCard` passando `barberSlug`): abre direto na **Etapa 2 (Serviço)**.
3. **Com barbeiro e serviço pré-selecionados** (`ServiceCard` em `/agendar/[slug]` passando `barberSlug` + `serviceId`): abre direto na **Etapa 3 (Data)**.
4. **Chatbot (`ChatbotWidget.tsx`)**: possui um fluxo paralelo próprio dentro do widget de chat que consome `BARBERS` estático de `src/data/barbers.ts` para listar serviços/preços, consulta `/api/bookings/slots` e envia para `/api/bookings/create` (ou WhatsApp).

---

## 2. Mapeamento das Cinco Etapas

### Etapa 1 — Barbeiro (`src/components/BookingModal/Step1Barber.tsx`)
* **Profissionais exibidos (4):**
  1. **Léo Nunes** (`id: "leo-nunes"`, `slug: "leo-nunes"`)
  2. **Neymar Aleffer** (`id: "aleffer-nunes"`, `slug: "aleffer-nunes"`, alias `"neymar-aleffer"`)
  3. **Hélio Victor** (`id: "helio-victor"`, `slug: "helio-victor"`)
  4. **Guilherme Oliveira** (`id: "guilherme-oliveira"`, `slug: "guilherme-oliveira"`)
* **Ordem dos cards:** A ordem acima é definida pelo array `BARBERS` em `src/data/barbers.ts` e preservada por `getDynamicBarbers()` em `src/lib/wixDynamicSync.ts`. No grid do modal (`grid-cols-2 md:grid-cols-4`), exibe 2 colunas no mobile e 4 colunas no desktop.
* **Carregamento inicial vs ao vivo:** Inicializa com `getAllBarbers()` (local) e imediatamente dispara `fetch("/api/bookings/services")` no `useEffect` para substituir o estado `barbers` pelos dados sincronizados do Wix Bookings.
* **Como funciona a seleção:** Ao clicar no card, chama `selectBarber(barber)` (`BookingContext.tsx`, linhas 225–232):
  * Define `selectedBarber = barber`.
  * Filtra `selectedServices` mantendo apenas serviços cujo `id` também exista no novo barbeiro (Nota: como os IDs no Wix são UUIDs compartilhados para serviços da equipe, trocar entre Neymar/Hélio/Guilherme mantém serviços em comum como `Barba`, mas trocar entre Léo e outro barbeiro descarta `Corte com Leo` / `Corte com Equipe` porque têm UUIDs diferentes).
  * Limpa `selectedTime` e `selectedSlotMetadata`.
  * Avança automaticamente para `step = 2`.
* **Armazenamento:** Estado React em memória (`selectedBarber: Barber | null`) dentro de `BookingProvider`.

### Etapa 2 — Serviço (`src/components/BookingModal/Step2Service.tsx`)
* **Carregamento dos serviços:** Inicializa com `selectedBarber?.services || []` e executa `fetch('/api/bookings/services?barberId=' + selectedBarber.id)` no `useEffect`, substituindo `liveServices` pela lista retornada pelo backend (`getDynamicBarbers()`).
* **Filtros de categoria (tabs):** `Todos` (`all`), `Cortes` (`cabelo`), `Combos` (`combo`), `Barba` (`barba`) e `Tratamentos` (`tratamento`). Tabs com contagem zero são ocultadas.
* **Dados exibidos no card:** Nome do serviço (`service.name`), descrição (`service.description`, limitada a 2 linhas via `line-clamp-2`), duração (`service.durationMinutes` min) e preço formatado (`service.formattedPrice`).
* **Seleção múltipla:**
  * Todo clique chama `handleServiceClick(service)` → `toggleService(service)` (`BookingContext.tsx`, linhas 264–277).
  * **Não há avanço automático** ao clicar em um serviço: o cliente precisa clicar no botão **"Avançar para Data"** na barra de resumo inferior (que recebe scroll automático via `summaryRef` quando um item é adicionado).
  * **Limite máximo:** **5 serviços** por agendamento (`selectedServices.length >= 5` exibe aviso amarelo e bloqueia novas adições).
  * **Duplicidade do mesmo ID:** Não permite adicionar o mesmo `service.id` duas vezes (clicar novamente desmarca).
* **Cálculo do total:** Executado em tempo real no `BookingContext.tsx` (linhas 87–88):
  * `totalPrice = selectedServices.reduce((sum, s) => sum + (s.price || 0), 0)`
  * `totalDurationMinutes = selectedServices.reduce((sum, s) => sum + (s.durationMinutes || 35), 0)`
* **Ordem de exibição dos serviços:** No fallback local (`barbers.ts`), os serviços seguem ordem curada (Corte, Combos, Barba, Sobrancelha...). **Na execução real conectada ao Wix**, a ordem exibida passa a ser a ordem retornada por `wixClient.services.queryServices().limit(100).find()` (ordem de UUID/API, colocando `Barba`, `Cabelo + Luzes`, `Coloração` antes de `Corte`).

### Etapa 3 — Data (`src/components/BookingModal/Step3Date.tsx`)
* **Funcionamento do calendário:** Grade mensal pura no frontend, calculada no fuso `America/Fortaleza` (UTC-3).
* **Datas disponibilizadas:**
  * Dias anteriores a `todayStr` ficam desabilitados (`isPast`, riscados e sem clique).
  * **Domingos (`day === 0`) ficam sempre desabilitados** com rótulo `Fechado` (`hidden sm:inline` no desktop).
  * O botão de mês anterior é desabilitado no mês atual.
  * **Atenção:** Há um comentário no código (`// Permite navegar até 3 meses no futuro`), porém `handleNextMonth()` não aplica limite — o usuário pode avançar meses indefinidamente.
* **Influência de barbeiro e serviços na Etapa 3:** **Nenhuma.** A Etapa 3 **não consulta o Wix** para verificar dias folgados, férias, bloqueios do barbeiro ou agenda lotada. Ela apenas exibe o resumo superior (barbeiro, serviços, duração total e valor total) e libera qualquer segunda a sábado a partir de hoje. A seleção da data chama `selectDate(dateStr)` e avança para `step = 4`.

### Etapa 4 — Horário (`src/components/BookingModal/Step4Time.tsx`)
* **Consulta ao Wix:** Dispara `GET /api/bookings/slots?date=YYYY-MM-DD&barberId=...` com `cache: "no-store"` e `AbortController` + controle de sequência (`requestSeqRef`) para evitar race conditions:
  * Se `selectedServices.length <= 1`: envia `&serviceId=${svc.wixServiceId || svc.id}` → backend chama `getVerifiedBarberSlots()` → `wixClient.availabilityTimeSlots.listAvailabilityTimeSlots(...)` filtrando por `resourceTypeId` de staff e `resourceIds: [barber.resourceId]` (com fallback `includeResourceTypeIds` se o Wix rejeitar `resourceTypes`).
  * Se `selectedServices.length > 1`: envia `&serviceIds=${ids.join(",")}` → backend chama `getVerifiedMultiServiceSlots()` → `wixClient.multiServiceAvailabilityTimeSlots.listMultiServiceAvailabilityTimeSlots(...)` passando `services: [{ serviceId, resourceTypes: [...] }]` e `location: { locationType: "BUSINESS", id: "c9ff9499-df93-470a-8ece-12f249208d4c" }`.
* **Cálculo da duração total na consulta de horários:**
  * Em **1 serviço**, o Wix já retorna `localStartDate` e `localEndDate` conforme a duração do serviço cadastrado no Wix; o backend calcula `durationMinutes = (slotEndUtcMs - slotStartUtcMs) / 60000`.
  * Em **2 a 5 serviços**, a API `listMultiServiceAvailabilityTimeSlots` do próprio Wix calcula janelas contínuas sem intervalos (`nestedTimeSlots`) somando a duração de cada serviço no catálogo Wix.
  * *Confirmado em execução local (`2026-12-02`):* Para Léo Nunes com `Corte com Leo` (40 min) + `Barba` (30 min), a API retornou `isMultiService: true`, `totalDuration: 70`, 10 slots livres, sendo o primeiro `08:40` até `09:50` (`70 min`) dividido em 2 `nestedTimeSlots` consecutivos (`08:40–09:20` e `09:20–09:50`).
* **Prevenção de conflitos de agenda:**
  1. Filtros do slot Wix: `slot.bookable`, `remainingCapacity > 0`, sem `tooLateToBook` e sem `bookOnlineDisabled`.
  2. Conferência de recurso (`slot.availableResources` deve incluir `barber.resourceId` quando presente).
  3. Bloqueio de horários passados no dia de hoje (`slotStartUtcMs <= nowMs` em UTC-3).
  4. **Dupla checagem obrigatória contra reservas ativas:** consulta `wixClient.extendedBookings.queryExtendedBookings()` para o dia inteiro (`00:00:00-03:00` até `23:59:59-03:00`), filtra reservas do barbeiro com status `CONFIRMED`, `APPROVED` ou `PENDING`, e invalida qualquer slot com sobreposição matemática (`slotStartUtcMs < booking.endMs && slotEndUtcMs > booking.startMs`).
* **Separação visual:** Divide em **Manhã (`08h às 12h`, `hour < 12`)** e **Tarde (`13h às 19h`, `hour >= 12`)**, exibindo horário de início, `até HH:mm` (`endTime`) e duração em minutos. Clicar em um slot chama `selectTime(slot.time, slot)` e avança para `step = 5`.

### Etapa 5 — Confirmação (`src/components/BookingModal/Step5Confirm.tsx`)
* **Informações apresentadas no resumo antes de confirmar:**
  * Foto, cargo (`Barber Profissional`) e nome do barbeiro.
  * **Valor Total** no topo direito do card: `R$ ${totalPrice.toFixed(2).replace(".", ",")}`.
  * Lista numerada (`1`, `2`, ...) com **cada serviço selecionado**, sua **duração individual** (`min`) e seu **preço formatado individual**.
  * **Data** formatada por extenso (`pt-BR`).
  * **Horário** inicial e **Término estimado** (`selectedSlotMetadata.endTime`).
  * **Duração Total** (`totalDurationMinutes min` + rótulo `"Sessão contínua oficial"`).
  * Banner indicando o membro Wix conectado (`Conectado como {member.name}`).
  * Campos do formulário: **Nome Completo** (obrigatório, mín. 3 caracteres), **WhatsApp / Celular** (obrigatório, máscara `(XX) XXXXX-XXXX`, 10–11 dígitos), **E-mail** (opcional), **Observações** (opcional). Nome, e-mail e telefone são pré-preenchidos automaticamente com os dados do `member` logado.
* **Como a reserva é criada no Wix (`POST /api/bookings/create`):**
  1. Verifica autenticação Wix Members (cookie `wix_member_tokens`).
  2. Valida nome, telefone, data, horário e barbeiro (`resourceId`).
  3. Calcula chave de idempotência (`computeIdempotencyKey`) e adquire travas de concorrência (`userLockKey` e `slotLockKey` via `.bookings_lock.json` localmente ou Upstash Redis na Vercel).
  4. Revalida os serviços em tempo real via `wixClient.services.getService(wixSvcId)` (rejeitando `hidden`, `INACTIVE`, `assinatura` ou `freestyle`).
  5. Revalida o slot em tempo real usando as mesmas funções da Etapa 4 (`verifySingleSlotAvailability` ou `verifySingleMultiServiceSlot`, incluindo `getAvailabilityTimeSlot` no fluxo single).
  6. Verifica `process.env.ENABLE_REAL_WIX_BOOKINGS === "true"` (atualmente **`true` no `.env.local` local**). Se fosse `false`, retornaria `DRY_RUN_VALIDATED` sem gravar no Wix.
  7. **Fluxo 1 serviço:** chama `wixClient.bookings.createBooking(...)` com `skipAvailabilityValidation: false`, `skipBusinessConfirmation: false`, `skipSelectedPaymentOptionValidation: true`. Se o Wix retornar status `"CREATED"`, chama `wixClient.bookings.confirmOrDeclineBooking(bookingId, { paymentStatus: "NOT_PAID" })`.
  8. **Fluxo 2–5 serviços:** monta `bookingsArray` usando os horários e `scheduleId` de `nestedTimeSlots` retornados na etapa anterior, chama `wixClient.bookings.createMultiServiceBooking(bookingsArray, { returnFullEntity: true, ... })`, confirma presencialmente com `confirmMultiServiceBooking(multiBookingId, { confirmBookingsInfo: [..., paymentStatus: "NOT_PAID"] })` se status inicial for `CREATED`/`PENDING`, e reconsulta `getMultiServiceBooking(multiBookingId)` para validar o status final (`CONFIRMED`, `PENDING` ou `DECLINED`).
* **Qual valor é efetivamente enviado e registrado no Wix:**
  * **O frontend envia `servicePrice`, `totalPrice` e `services[].price` no JSON para `/api/bookings/create`, mas o backend NÃO envia nenhum campo de preço para o Wix Bookings.**
  * Tanto `createBooking` quanto `createMultiServiceBooking` recebem apenas `serviceId`, `scheduleId`, `sessionId`, `startDate`, `endDate`, `timezone`, `resource`, `location`, `contactDetails` e `notes`, com `paymentStatus: "NOT_PAID"`.
  * **Conclusão:** O valor registrado na reserva dentro do Wix Bookings é **sempre o preço oficial cadastrado no serviço (`serviceId`) no painel do Wix**, jamais o cálculo feito no frontend.

---

## 3. Identificadores dos Profissionais e Serviços

### Profissionais (Confirmado no código e no Wix)

| Ordem | Nome Exibido | `id` (App) | `slug` (URL) | `resourceId` (Wix Bookings) | `staffMemberId` (Wix Staff) |
|---|---|---|---|---|---|
| 1 | **Léo Nunes** | `leo-nunes` | `leo-nunes` | `76570209-101f-409b-af97-b445bdb63125` | `bdf56958-d4dd-306e-843c-e1196ed10cf5` |
| 2 | **Neymar Aleffer** | `aleffer-nunes` | `aleffer-nunes` (alias `neymar-aleffer`) | `ea570fb8-8b9c-493d-af1b-437f2b7a9883` | `c15d5bed-29e6-3281-a51d-8cceca66eb98` |
| 3 | **Hélio Victor** | `helio-victor` | `helio-victor` | `9ede92c1-dc85-4536-895f-5a9ec6665612` | `6fb93b4a-712e-35de-94a6-218aa9723c9b` |
| 4 | **Guilherme Oliveira** | `guilherme-oliveira` | `guilherme-oliveira` | `106d620c-2150-4558-98bb-ad2777bd32e3` | `e4588e6f-88a3-4dc5-a927-736ea0d5ce8a` |

> **Observação encontrada no Wix (`resources.queryResources`):** Existe um **5º recurso ativo** no Wix chamado `GUILHERME OLIVEIRA` com ID `1b59b0e0-4405-4f69-9fed-77994b89fae0` sem vínculo com nenhum staff member ou serviço retornado no app (recurso duplicado/órfão no Wix).
> **Location ID padrão no Wix:** `c9ff9499-df93-470a-8ece-12f249208d4c`.
> **Resource Type ID (Staff) no Wix:** `1cd44cf8-756f-41c3-bd90-3e2ffcaf1155`.

### Todos os Serviços Encontrados no Projeto (20 no Wix Bookings + Fallback Local)

Abaixo estão **todos os 20 serviços** retornados pela consulta direta ao Wix Bookings (`services.queryServices`) e sua presença/mapeamento no fallback local (`src/data/barbers.ts`):

| # | Nome Exato (Wix) | `wixServiceId` | Cat. (App) | Preço Wix | Duração Wix | Status / Visibilidade no Modal | Presente em `barbers.ts`? |
|---|---|---|---|---|---|---|---|
| 1 | `Corte com Leo` | `71a2e1ca-2bce-410f-8d98-a64a5225a9ab` | `cabelo` | **R$ 40,00** | 40 min | Visível (só Léo) | Sim (`CORTE COM LÉO`, R$ 40, 40m) |
| 2 | `Corte com Equipe` | `5fdf0f3a-8e3e-4009-8421-4467ef3b3871` | `cabelo` | **R$ 35,00** | 40 min | Visível (Neymar, Hélio, Guilherme) | Sim (`CORTE DE CABELO`, R$ 35, 40m) |
| 3 | `Barba` | `2d00c842-d8b6-4f0f-af3d-d14107bea561` | `barba` | **R$ 25,00** | 30 min | Visível (todos os 4) | Sim, **divergente** (R$ 20,00, 30m) |
| 4 | `Sobrancelha` | `ee6ce61d-93fd-402f-8e89-dfe8b0f559d2` | `tratamento` | **R$ 15,00** | 10 min | Visível (todos os 4) | Sim, **divergente** (R$ 10,00, 10m) |
| 5 | `Cabelo + Barba com Leo` | `f8b38ec2-82fe-41f6-9248-4a4913dbbd02` | `combo` | **R$ 65,00** | 60 min | Visível (só Léo) | Sim, **divergente** (R$ 60,00, 60m) |
| 6 | `Cabelo + Barba` | `5b84cd2e-9bcc-4281-97ff-d27bdc6ac309` | `combo` | **R$ 60,00** | 60 min | Visível (Neymar, Hélio, Guilherme) | Sim, **divergente** (R$ 55,00, 60m) |
| 7 | `Cabelo + Sobrancelha com Leo` | `bbb28966-e7c4-4290-8135-3db8d8d1c8b7` | `combo` | **R$ 55,00** | 40 min | Visível (só Léo) | Sim, **divergente** (R$ 50,00, 40m) |
| 8 | `Cabelo + Sobrancelha` | `66165be6-4510-4fe1-8cf2-00436501e0d1` | `combo` | **R$ 50,00** | 40 min | Visível (Neymar, Hélio, Guilherme) | Sim, **divergente** (R$ 45,00, 40m) |
| 9 | `Cabelo + Barba + Sobrancelha com Leo` | `bc1b2625-68be-49f3-beeb-a5a2108affc7` | `combo` | **R$ 70,00** | 60 min | Visível (só Léo) | Sim (R$ 70,00, 60m) |
| 10 | `Cabelo + Barba + Sobrancelha` | `27fa2a23-52e3-4897-86ed-3150f047a7a0` | `combo` | **R$ 70,00** | 60 min | Visível (Neymar, Hélio, Guilherme) | Sim, **divergente** (R$ 65,00, 60m) |
| 11 | `Hidratação` | `c0a10935-85ac-4296-8a02-3cb4087c2e87` | `tratamento` | **R$ 20,00** | 20 min | Visível (todos os 4) | Sim, **divergente** (R$ 15,00, 20m) |
| 12 | `Limpeza Facial` | `c152abfe-01eb-4af6-b0ef-d61140ef74ef` | `tratamento` | **R$ 30,00** | 30 min | Visível (todos os 4) | Sim (R$ 30,00, 30m) |
| 13 | `Penteado` | `af2c1043-0e8a-4c58-9e8b-f0ea5c41b269` | `tratamento`* | **R$ 10,00** | 15 min | Visível (todos os 4) | Sim (`cabelo`, Léo/Hélio apenas) |
| 14 | `Botox` | `72c69ddf-b07a-4016-ba45-e3559d2c458b` | `tratamento` | **R$ 60,00** | 60 min | Visível (Léo, Neymar, Hélio) | Parcial, **divergente** (R$ 55,00, Léo/Hélio) |
| 15 | `Luzes` | `c55a5ddd-4600-412e-9e57-3f5f250a01b7` | `tratamento` | **R$ 60,00** | 60 min | Visível (Léo, Hélio, Guilherme) | **Não** |
| 16 | `Cabelo + Luzes` | `4e474f36-266e-48ab-936a-85f78e04189b` | `combo` | **R$ 90,00** | 60 min | Visível (Léo, Hélio, Guilherme) | **Não** |
| 17 | `Coloração` | `5d399cd1-6d74-493a-8d20-5f9d56b2c290` | `tratamento` | **R$ 25,00** | 60 min | Visível (Léo, Neymar, Hélio) | **Não** |
| 18 | `Platinado ` *(espaço no final)* | `af100f06-1333-44b6-ad4e-dc9df784ecb6` | `tratamento` | **R$ 160,00** | 60 min | Visível (Léo, Guilherme) | **Não** |
| 19 | `Freestyle ` *(espaço no final)* | `79950bc3-e6e7-4a05-9c3c-332ea63de388` | — | R$ 5,00 | 5 min | **Ocultado pelo código** (`wixDynamicSync.ts` e `create/route.ts`) | Não |
| 20 | `Pigmentação Lateral` | `2935e1c8-f4ad-4f0e-a3f9-56238b795311` | — | R$ 10,00 | 60 min | **Oculto no Wix (`hidden: true`)** e filtrado por `wixDynamicSync.ts` | Não |

*\*Nota sobre `Penteado`: Em `src/data/barbers.ts`, está com `category: "cabelo"`, mas em `src/lib/wixDynamicSync.ts` (linha 157) é reclassificado como `category: "tratamento"`.*

---

## 4. Auditoria Individual dos Barbeiros & Tabela Comparativa

### 4.1. Léo Nunes (`leo-nunes`)
* **Serviços exibidos na interface (14 no Wix ao vivo / 10 no fallback local):**
  * **Cortes (1):** `Corte com Leo` (R$ 40,00 · 40 min).
  * **Combos (4):** `Cabelo + Barba com Leo` (R$ 65,00 · 60 min), `Cabelo + Barba + Sobrancelha com Leo` (R$ 70,00 · 60 min), `Cabelo + Sobrancelha com Leo` (R$ 55,00 · 40 min), `Cabelo + Luzes` (R$ 90,00 · 60 min).
  * **Barba (1):** `Barba` (R$ 25,00 · 30 min).
  * **Tratamentos (8):** `Botox` (R$ 60,00 · 60 min), `Coloração` (R$ 25,00 · 60 min), `Hidratação` (R$ 20,00 · 20 min), `Limpeza Facial` (R$ 30,00 · 30 min), `Luzes` (R$ 60,00 · 60 min), `Penteado` (R$ 10,00 · 15 min), `Platinado ` (R$ 160,00 · 60 min), `Sobrancelha` (R$ 15,00 · 10 min).
* **Serviços indisponíveis:** `Corte com Equipe`, `Cabelo + Barba`, `Cabelo + Sobrancelha`, `Cabelo + Barba + Sobrancelha` (versões da equipe), `Freestyle ` (bloqueado no código) e `Pigmentação Lateral` (`hidden: true` no Wix).
* **Diferenças em relação aos outros barbeiros:**
  * É o **único** que tem todos os 14 serviços visíveis ativos.
  * Possui serviços e combos exclusivos (`... com Leo`) com preços R$ 5,00 acima dos combos da equipe (`Corte com Leo` R$ 40 vs R$ 35; `Cabelo + Barba com Leo` R$ 65 vs R$ 60; `Cabelo + Sobrancelha com Leo` R$ 55 vs R$ 50).
  * **Exceção crítica:** `Cabelo + Barba + Sobrancelha com Leo` está **R$ 70,00**, exatamente o mesmo preço do combo da equipe (`Cabelo + Barba + Sobrancelha`, R$ 70,00)!
* **Cálculo da interface e envio ao Wix:** Soma o campo `price` dos serviços selecionados no `BookingContext` e envia para `/api/bookings/create`, que cria a reserva usando os `wixServiceId` oficiais ligados ao `resourceId` `76570209-101f-409b-af97-b445bdb63125`.

### 4.2. Neymar Aleffer (`aleffer-nunes` / alias `neymar-aleffer`)
* **Serviços exibidos na interface (11 no Wix ao vivo / 8 no fallback local):**
  * **Cortes (1):** `Corte com Equipe` (R$ 35,00 · 40 min).
  * **Combos (3):** `Cabelo + Barba` (R$ 60,00 · 60 min), `Cabelo + Barba + Sobrancelha` (R$ 70,00 · 60 min), `Cabelo + Sobrancelha` (R$ 50,00 · 40 min).
  * **Barba (1):** `Barba` (R$ 25,00 · 30 min).
  * **Tratamentos (6):** `Botox` (R$ 60,00 · 60 min), `Coloração` (R$ 25,00 · 60 min), `Hidratação` (R$ 20,00 · 20 min), `Limpeza Facial` (R$ 30,00 · 30 min), `Penteado` (R$ 10,00 · 15 min), `Sobrancelha` (R$ 15,00 · 10 min).
* **Serviços indisponíveis:** `Luzes`, `Cabelo + Luzes`, `Platinado `, serviços exclusivos `... com Leo`, `Freestyle ` e `Pigmentação Lateral`.
* **Diferenças em relação aos outros barbeiros:**
  * É o profissional com **menor catálogo visível (11 serviços)**: não atende serviços de descoloração (`Luzes`, `Cabelo + Luzes`, `Platinado `).
  * No fallback local (`barbers.ts`), `Botox` e `Penteado` não existem para ele, mas na API ao vivo do Wix ambos aparecem disponíveis.
* **Cálculo da interface e envio ao Wix:** Soma aritmética no `BookingContext`; envia `barberId: "aleffer-nunes"`, `resourceId: "ea570fb8-8b9c-493d-af1b-437f2b7a9883"`.

### 4.3. Hélio Victor (`helio-victor`)
* **Serviços exibidos na interface (13 no Wix ao vivo / 10 no fallback local):**
  * **Cortes (1):** `Corte com Equipe` (R$ 35,00 · 40 min).
  * **Combos (4):** `Cabelo + Barba` (R$ 60,00 · 60 min), `Cabelo + Barba + Sobrancelha` (R$ 70,00 · 60 min), `Cabelo + Sobrancelha` (R$ 50,00 · 40 min), `Cabelo + Luzes` (R$ 90,00 · 60 min).
  * **Barba (1):** `Barba` (R$ 25,00 · 30 min).
  * **Tratamentos (7):** `Botox` (R$ 60,00 · 60 min), `Coloração` (R$ 25,00 · 60 min), `Hidratação` (R$ 20,00 · 20 min), `Limpeza Facial` (R$ 30,00 · 30 min), `Luzes` (R$ 60,00 · 60 min), `Penteado` (R$ 10,00 · 15 min), `Sobrancelha` (R$ 15,00 · 10 min).
* **Serviços indisponíveis:** `Platinado `, serviços exclusivos `... com Leo`, `Freestyle ` e `Pigmentação Lateral`.
* **Diferenças em relação aos outros barbeiros:**
  * Possui `Luzes`, `Cabelo + Luzes`, `Botox` e `Coloração`, mas **não possui `Platinado `** (diferente de Léo e Guilherme).
* **Cálculo da interface e envio ao Wix:** Soma aritmética no `BookingContext`; envia `barberId: "helio-victor"`, `resourceId: "9ede92c1-dc85-4536-895f-5a9ec6665612"`.

### 4.4. Guilherme Oliveira (`guilherme-oliveira`)
* **Serviços exibidos na interface (12 no Wix ao vivo / 8 no fallback local):**
  * **Cortes (1):** `Corte com Equipe` (R$ 35,00 · 40 min).
  * **Combos (4):** `Cabelo + Barba` (R$ 60,00 · 60 min), `Cabelo + Barba + Sobrancelha` (R$ 70,00 · 60 min), `Cabelo + Sobrancelha` (R$ 50,00 · 40 min), `Cabelo + Luzes` (R$ 90,00 · 60 min).
  * **Barba (1):** `Barba` (R$ 25,00 · 30 min).
  * **Tratamentos (6):** `Hidratação` (R$ 20,00 · 20 min), `Limpeza Facial` (R$ 30,00 · 30 min), `Luzes` (R$ 60,00 · 60 min), `Penteado` (R$ 10,00 · 15 min), `Platinado ` (R$ 160,00 · 60 min), `Sobrancelha` (R$ 15,00 · 10 min).
* **Serviços indisponíveis:** `Botox`, `Coloração`, serviços exclusivos `... com Leo`, `Freestyle ` e `Pigmentação Lateral`.
* **Diferenças em relação aos outros barbeiros:**
  * É o **único da equipe (além do Léo) que realiza `Platinado `** (R$ 160,00).
  * É o **único que NÃO realiza `Botox` nem `Coloração`** no catálogo atual do Wix.
  * No fallback local (`barbers.ts`), suas `bookingUrl` usam links encurtados `https://wix.to/...`, enquanto os outros usam URLs completas `leonunesbarbearia.com/booking-calendar/...` (na API dinâmica usa `s.urls?.bookingPage`).
* **Cálculo da interface e envio ao Wix:** Soma aritmética no `BookingContext`; envia `barberId: "guilherme-oliveira"`, `resourceId: "106d620c-2150-4558-98bb-ad2777bd32e3"`.

---

### 4.5. Tabela Comparativa Completa de Preços (Wix Real vs Fallback Local)

> Legenda: Valores em **negrito** representam o **preço real ao vivo no Wix** (exibido no Modal e nas páginas `/agendar/[slug]`). Entre parênteses está o valor no arquivo estático `src/data/barbers.ts` quando divergente ou ausente.

| Serviço / Combo | Léo | Neymar | Hélio | Guilherme |
|---|---|---|---|---|
| **Corte** (`Corte com Leo` / `Corte com Equipe`) | **R$ 40,00** (40m) | **R$ 35,00** (40m) | **R$ 35,00** (40m) | **R$ 35,00** (40m) |
| **Barba** | **R$ 25,00** (30m) *(local: R$ 20)* | **R$ 25,00** (30m) *(local: R$ 20)* | **R$ 25,00** (30m) *(local: R$ 20)* | **R$ 25,00** (30m) *(local: R$ 20)* |
| **Sobrancelha** | **R$ 15,00** (10m) *(local: R$ 10)* | **R$ 15,00** (10m) *(local: R$ 10)* | **R$ 15,00** (10m) *(local: R$ 10)* | **R$ 15,00** (10m) *(local: R$ 10)* |
| **Cabelo + Barba** (`... com Leo` / Equipe) | **R$ 65,00** (60m) *(local: R$ 60)* | **R$ 60,00** (60m) *(local: R$ 55)* | **R$ 60,00** (60m) *(local: R$ 55)* | **R$ 60,00** (60m) *(local: R$ 55)* |
| **Cabelo + Sobrancelha** (`... com Leo` / Equipe) | **R$ 55,00** (40m) *(local: R$ 50)* | **R$ 50,00** (40m) *(local: R$ 45)* | **R$ 50,00** (40m) *(local: R$ 45)* | **R$ 50,00** (40m) *(local: R$ 45)* |
| **Cabelo + Barba + Sobrancelha** (`... com Leo` / Equipe) | **R$ 70,00** (60m) *(local: R$ 70)* | **R$ 70,00** (60m) *(local: R$ 65)* | **R$ 70,00** (60m) *(local: R$ 65)* | **R$ 70,00** (60m) *(local: R$ 65)* |
| **Cabelo + Luzes** | **R$ 90,00** (60m) *(não no local)* | Indisponível | **R$ 90,00** (60m) *(não no local)* | **R$ 90,00** (60m) *(não no local)* |
| **Luzes** | **R$ 60,00** (60m) *(não no local)* | Indisponível | **R$ 60,00** (60m) *(não no local)* | **R$ 60,00** (60m) *(não no local)* |
| **Botox** | **R$ 60,00** (60m) *(local: R$ 55)* | **R$ 60,00** (60m) *(não no local)* | **R$ 60,00** (60m) *(local: R$ 55)* | Indisponível |
| **Hidratação** | **R$ 20,00** (20m) *(local: R$ 15)* | **R$ 20,00** (20m) *(local: R$ 15)* | **R$ 20,00** (20m) *(local: R$ 15)* | **R$ 20,00** (20m) *(local: R$ 15)* |
| **Limpeza Facial** | **R$ 30,00** (30m) | **R$ 30,00** (30m) | **R$ 30,00** (30m) | **R$ 30,00** (30m) |
| **Penteado** | **R$ 10,00** (15m) | **R$ 10,00** (15m) *(não no local)* | **R$ 10,00** (15m) | **R$ 10,00** (15m) *(não no local)* |
| **Coloração** | **R$ 25,00** (60m) *(não no local)* | **R$ 25,00** (60m) *(não no local)* | **R$ 25,00** (60m) *(não no local)* | Indisponível |
| **Platinado** (`Platinado `) | **R$ 160,00** (60m) *(não no local)* | Indisponível | Indisponível | **R$ 160,00** (60m) *(não no local)* |
| **Freestyle** *(filtrado/bloqueado)* | R$ 5,00 (5m) — oculto | R$ 5,00 (5m) — oculto | R$ 5,00 (5m) — oculto | R$ 5,00 (5m) — oculto |
| **Pigmentação Lateral** *(hidden no Wix)* | R$ 10,00 (60m) — oculto | Indisponível | R$ 10,00 (60m) — oculto | R$ 10,00 (60m) — oculto |

---

## 5. Origem dos Preços e Mapeamento de Arquivos/Funções

### De onde vêm os preços atualmente?
1. **Fonte primária em operação (quando `WIX_API_KEY` e `WIX_SITE_ID` estão presentes):** **API do Wix Bookings** (`wixClient.services.queryServices()` e `wixClient.services.getService()`), lendo `payment.fixed.price.value` (com cache Next.js de 180 segundos via `unstable_cache` e tag `"wix-services"`). Todos os 20 serviços no Wix estão configurados com `payment.rateType: "FIXED"`.
2. **Fonte de fallback / inicialização / Chatbot:** **`src/data/barbers.ts`** (`BARBERS`), que contém preços e lista de serviços **desatualizados** em relação ao Wix.
3. **Cálculos do frontend:** Apenas somatório simples em `BookingContext.tsx` para exibição na Etapa 2, Etapa 3 e Etapa 5. Não há regras de desconto ou tabelas de preço por profissional no frontend fora dos dados do serviço.

### Arquivos e Funções Responsáveis

| Responsabilidade | Arquivo(s) | Função(ões) |
|---|---|---|
| **1. Carregar os serviços** | `src/lib/wixDynamicSync.ts`<br>`src/app/api/bookings/services/route.ts`<br>`src/data/barbers.ts` | `fetchWixOfficialServices()`, `getDynamicOfficialServices()`, `getDynamicBarbers()`, `GET()`, `getAllBarbers()` |
| **2. Filtrar serviços por barbeiro** | `src/lib/wixDynamicSync.ts`<br>`src/components/BookingModal/Step2Service.tsx` | `getDynamicBarbers()` (filtra `s.resourceIds.includes(resourceId)` e remove `assinatura`/`freestyle`); `Step2Service()` (filtra por categoria nas tabs) |
| **3. Exibir os preços** | `src/components/BookingModal/Step2Service.tsx`<br>`src/components/BookingModal/Step5Confirm.tsx`<br>`src/components/ServiceCard.tsx`<br>`src/components/Chatbot/ChatbotWidget.tsx` | Renderização de `service.formattedPrice` (Modal e `/agendar/[slug]` usam API Wix; **`ChatbotWidget` usa `BARBERS` estático!**) |
| **4. Calcular o valor total** | `src/context/BookingContext.tsx`<br>`src/app/api/bookings/create/route.ts`<br>`src/lib/chatbotEngine.ts` | `totalPrice` (`selectedServices.reduce(...)` no `BookingProvider`); `totalPriceValue` em `handleMultiServiceBookingFlow`; `parseTotalPrice()` no chatbot |
| **5. Montar o resumo final** | `src/components/BookingModal/Step5Confirm.tsx`<br>`src/components/BookingModal/Step3Date.tsx` | `Step5Confirm()` (lê `selectedBarber`, `selectedServices`, `totalPrice`, `totalDurationMinutes`, `selectedDate`, `selectedTime`, `selectedSlotMetadata`, `customer`) |
| **6. Enviar os dados ao Wix Bookings** | `src/context/BookingContext.tsx`<br>`src/app/api/bookings/create/route.ts` | `submitBooking()` (POST para `/api/bookings/create`); `POST()` → `wixClient.bookings.createBooking()` + `confirmOrDeclineBooking()`; `handleMultiServiceBookingFlow()` → `wixClient.bookings.createMultiServiceBooking()` + `confirmMultiServiceBooking()` |

### Divergências Identificadas entre Preço Visual e Valor Registrado

1. **Desalinhamento massivo entre `src/data/barbers.ts` e Wix Bookings ao vivo:**
   * `Barba` (R$ 20 local vs **R$ 25 Wix**), `Sobrancelha` (R$ 10 local vs **R$ 15 Wix**), `Hidratação` (R$ 15 local vs **R$ 20 Wix**), `Botox` (R$ 55 local vs **R$ 60 Wix**), `Cabelo + Barba com Leo` (R$ 60 vs **R$ 65**), `Cabelo + Sobrancelha com Leo` (R$ 50 vs **R$ 55**), `Cabelo + Barba` (R$ 55 vs **R$ 60**), `Cabelo + Sobrancelha` (R$ 45 vs **R$ 50**), `Cabelo + Barba + Sobrancelha` equipe (R$ 65 vs **R$ 70**), além de `Luzes`, `Cabelo + Luzes`, `Coloração` e `Platinado ` totalmente ausentes de `barbers.ts`.
   * **Impacto prático:** Se o Wix falhar momentaneamente ou cair no fallback, o cliente verá preços R$ 5,00 mais baixos do que os cobrados no Wix.
2. **Chatbot exibindo preços antigos (`src/components/Chatbot/ChatbotWidget.tsx`):**
   * O `ChatbotWidget` importa `BARBERS` diretamente de `@/data/barbers` (linha 6) sem consultar `/api/bookings/services`. Assim, **o chatbot exibe hoje preços desatualizados** (ex.: Barba R$ 20,00 em vez de R$ 25,00; Cabelo + Barba R$ 55,00 em vez de R$ 60,00), enquanto o Modal exibe os preços do Wix.
3. **Cache de 3 minutos (`revalidate: 180`):**
   * Se um preço for alterado no painel do Wix, `getDynamicOfficialServices` pode continuar exibindo o preço antigo por até 3 minutos (`unstable_cache`), enquanto `POST /api/bookings/create` lê `getService()` em tempo real e o Wix grava o preço atualizado.
4. **Inconsistência em `wixAvailability.ts` e `create/route.ts` importando `barbers.ts` estático:**
   * Tanto `wixAvailability.ts` (linha 1) quanto `create/route.ts` (linha 2) usam `getBarberById`/`getBarberBySlug` do arquivo estático `@/data/barbers` em vez de `getDynamicBarbers()`.
   * Para serviços que existem no Wix mas não em `barbers.ts` (`Luzes`, `Cabelo + Luzes`, `Coloração`, `Platinado `, `Botox` do Neymar), `localService` resulta em `undefined`. Em `getVerifiedMultiServiceSlots`, a duração de cálculo cai para o fallback `35 min` (linha 740) quando o serviço não está em `barbers.ts` (embora o slot real retorne o intervalo de `localStartDate`/`localEndDate` do Wix).
5. **Preços no painel `/admin` (`src/lib/admin/source.ts` e `demo.ts`):**
   * `WixSource.services()` lê `payment.fixed.price.value` quando `rateType === "FIXED"`. Já `src/lib/admin/demo.ts` tem preços antigos de exemplo (`s2: 5500` centavos).

---

## 6. Combos e Múltiplos Serviços

* **Como os combos estão cadastrados:** Todos os combos (`Cabelo + Barba`, `Cabelo + Barba + Sobrancelha`, `Cabelo + Sobrancelha`, `Cabelo + Luzes` e suas versões `... com Leo`) são **serviços independentes cadastrados diretamente no Wix Bookings** com preço fixo próprio (`rateType: "FIXED"`), duração própria (40 ou 60 min) e UUID próprio.
* **Desconto automático:** **Não existe desconto automático** no site nem no Wix ao combinar múltiplos serviços individuais no carrinho da Etapa 2.
  * *Exemplo prático com Léo Nunes:* selecionar o combo `Cabelo + Barba + Sobrancelha com Leo` custa **R$ 70,00** (60 min); selecionar `Corte com Leo` (R$ 40) + `Barba` (R$ 25) + `Sobrancelha` (R$ 15) separadamente custa **R$ 80,00** (80 min).
* **Risco de cobrança duplicada / sobreposição:** **SIM — risco alto.**
  * A Etapa 2 permite selecionar até 5 itens diferentes pelo `service.id`. Não há nenhuma trava lógica que impeça o cliente de marcar `Cabelo + Barba + Sobrancelha` **e também** marcar `Corte com Equipe`, `Barba` ou `Sobrancelha` no mesmo agendamento. Se o fizer, o total soma ambos os valores e o Wix cria reservas consecutivas duplicando o mesmo serviço e tempo.
* **Cálculo de duração em múltiplos serviços:**
  * Frontend (`BookingContext`): soma direta de `durationMinutes` de cada item.
  * Backend (`wixAvailability.ts`): chama `multiServiceAvailabilityTimeSlots.listMultiServiceAvailabilityTimeSlots` no Wix, que retorna apenas horários onde todos os serviços cabem consecutivamente sem lacunas no recurso do barbeiro, retornando `nestedTimeSlots` individuais.
  * Criação (`create/route.ts`): envia `createMultiServiceBooking` criando N sub-reservas vinculadas a um `multiServiceBookingId` único.
* **Suporte atual a preços diferentes por profissional:**
  * **Nativo por preço variável (`VARIED`):** **Não utilizado.** Todos os serviços estão com `rateType: "FIXED"` no Wix e `createBooking` não envia preço customizado.
  * **Por serviço separado (como funciona hoje):** **Sim.** Para cobrar diferente do Léo vs equipe, existem serviços separados no Wix (`Corte com Leo` vs `Corte com Equipe`, `Cabelo + Barba com Leo` vs `Cabelo + Barba`, etc.) vinculados via `staffMemberIds` apenas aos respectivos profissionais.

---

## 7. Comparação com os Novos Preços Solicitados

Abaixo está o comparativo exato entre a estrutura **atual no Wix / código** e a **nova tabela pretendida** (sem aplicar alterações):

### Serviços Individuais

| Serviço Solicitado | Novo Preço | Situação Atual no Wix | Situação Atual em `barbers.ts` | O que precisa mudar? |
|---|---|---|---|---|
| **Corte** | **R$ 35,00** | `Corte com Equipe`: **R$ 35,00** (Neymar, Hélio, Guilherme)<br>`Corte com Leo`: **R$ 40,00** (Léo) | `CORTE DE CABELO`: R$ 35,00<br>`CORTE COM LÉO`: R$ 40,00 | **Decisão de negócio necessária:** `Corte com Equipe` já está R$ 35,00. Para Léo Nunes, se "Corte: R$ 35,00" aplicar a todos, alterar `Corte com Leo` (`71a2e1ca-...`) de R$ 40 → R$ 35 no Wix e em `barbers.ts`. Se Léo mantiver R$ 40,00, nenhuma alteração no Wix para Corte. |
| **Barba** | **R$ 25,00** | `Barba` (`2d00c842-...`): **R$ 25,00** (todos os 4) | `BARBA`: **R$ 20,00** (desatualizado!) | Wix já está correto (R$ 25,00). Atualizar `barbers.ts` (4 barbeiros) de R$ 20 → R$ 25 para alinhar fallback e Chatbot. |
| **Luzes** | **R$ 60,00** | `Luzes` (`c55a5ddd-...`): **R$ 60,00** (Léo, Hélio, Guilherme; ausente em Neymar) | **Ausente** em `barbers.ts` | Wix já está R$ 60,00. Verificar se Neymar também deve fazer `Luzes` (hoje não vinculado no Wix) e incluir o serviço em `barbers.ts`. |
| **Botox** | **R$ 60,00** | `Botox` (`72c69ddf-...`): **R$ 60,00** (Léo, Neymar, Hélio; ausente em Guilherme) | `BOTOX`: **R$ 55,00** (apenas Léo e Hélio) | Wix já está R$ 60,00. Verificar se Guilherme também deve fazer `Botox` e atualizar `barbers.ts` de R$ 55 → R$ 60 (e adicionar a Neymar). |
| **Sobrancelha** | **R$ 15,00** | `Sobrancelha` (`ee6ce61d-...`): **R$ 15,00** (todos os 4) | `SOBRANCELHA`: **R$ 10,00** (desatualizado!) | Wix já está correto (R$ 15,00). Atualizar `barbers.ts` (4 barbeiros) de R$ 10 → R$ 15. |

### Combos

| Combo Solicitado | Novo Preço | Situação Atual no Wix | Situação Atual em `barbers.ts` | O que precisa mudar? |
|---|---|---|---|---|
| **Cabelo + Barba** *(para todos)* | **R$ 60,00** | Equipe (`5b84cd2e-...`): **R$ 60,00**<br>Léo (`f8b38ec2-...`): **R$ 65,00** | Equipe: **R$ 55,00**<br>Léo: **R$ 60,00** | **No Wix:** Reduzir `Cabelo + Barba com Leo` (`f8b38ec2-...`) de **R$ 65,00 → R$ 60,00** (ou unificá-lo ao serviço `Cabelo + Barba` vinculando o Léo ao `5b84cd2e-...`).<br>**Em `barbers.ts`:** Atualizar Equipe de R$ 55 → R$ 60 (Léo já está R$ 60 no fallback). |
| **Cabelo + Barba + Sobrancelha** *(Neymar, Hélio, Guilherme)* | **R$ 70,00** | `Cabelo + Barba + Sobrancelha` (`27fa2a23-...`): **R$ 70,00** | `CABELO + BARBA + SOBRANCELHA`: **R$ 65,00** | Wix já está correto (R$ 70,00). Atualizar `barbers.ts` (Neymar, Hélio, Guilherme) de R$ 65 → R$ 70. |
| **Cabelo + Barba + Sobrancelha com Léo** *(exclusivo Léo)* | **R$ 75,00** | `Cabelo + Barba + Sobrancelha com Leo` (`bc1b2625-...`): **R$ 70,00** | `CABELO + BARBA + SOBRANCELHA COM LÉO`: **R$ 70,00** | **No Wix:** Alterar o preço de `bc1b2625-...` de **R$ 70,00 → R$ 75,00**.<br>**Em `barbers.ts`:** Atualizar `ln-cabelo-barba-sobrancelha` de R$ 70 → R$ 75.<br>*Observação:* O serviço `bc1b2625-...` já está vinculado exclusivamente ao `resourceId` de Léo Nunes no Wix. |

### Outros Serviços/Combos Existentes no Wix (Fora da Lista Solicitada)
Para evitar inconsistências futuras, será necessário revisar também:
* `Cabelo + Sobrancelha com Leo` (`bbb28966-...`): hoje **R$ 55,00** no Wix (R$ 50,00 em `barbers.ts`).
* `Cabelo + Sobrancelha` equipe (`66165be6-...`): hoje **R$ 50,00** no Wix (R$ 45,00 em `barbers.ts`).
* `Cabelo + Luzes` (`4e474f36-...`): hoje **R$ 90,00** no Wix (ausente em `barbers.ts`).
* `Hidratação` (`c0a10935-...`): hoje **R$ 20,00** no Wix (R$ 15,00 em `barbers.ts`).
* `Limpeza Facial` (`c152abfe-...`): **R$ 30,00** (alinhado).
* `Penteado` (`af2c1043-...`): **R$ 10,00** (ausente para Neymar/Guilherme em `barbers.ts`).
* `Coloração` (`5d399cd1-...`): **R$ 25,00** no Wix (ausente em `barbers.ts`).
* `Platinado ` (`af100f06-...`): **R$ 160,00** no Wix (ausente em `barbers.ts`).

---

## 8. Arquivos e Funções que Precisarão Ser Alterados (Quando For Implementar)

1. **Painel Wix Bookings (fonte da verdade de preços e criação de reserva):**
   * Atualizar os preços dos serviços `f8b38ec2-82fe-41f6-9248-4a4913dbbd02` (`Cabelo + Barba com Leo` → R$ 60,00) e `bc1b2625-68be-49f3-beeb-a5a2108affc7` (`Cabelo + Barba + Sobrancelha com Leo` → R$ 75,00), além de confirmar `Corte com Leo` (`71a2e1ca-...`) e vínculos de `staffMemberIds`.
   * Após alterar no Wix, revalidar o cache Next.js via `POST /api/revalidate` (tag `wix-services`) ou aguardar 180s.
2. **`src/data/barbers.ts`:**
   * Sincronizar `BARBERS` (preços, nomes, UUIDs e inclusão de `Luzes`, `Cabelo + Luzes`, `Coloração`, `Platinado `, `Botox` para Neymar e `Penteado` para Neymar/Guilherme) para eliminar divergências no fallback, no `ChatbotWidget` e nas buscas locais.
3. **`src/components/Chatbot/ChatbotWidget.tsx`:**
   * Migrar de `BARBERS` estático para consumo dinâmico via `/api/bookings/services` (ou manter `barbers.ts` rigorosamente sincronizado) para que o Chatbot nunca exiba preços diferentes do Modal.
4. **`src/lib/wixAvailability.ts` e `src/app/api/bookings/create/route.ts`:**
   * Substituir chamadas a `getBarberById`/`getBarberBySlug` (estático) por `getDynamicBarberById`/`getDynamicBarberBySlug` (ou consultar a duração do serviço dinâmico) para evitar fallback incorreto de `35 min` em serviços novos.
5. **`src/components/BookingModal/Step2Service.tsx` e `src/context/BookingContext.tsx` (melhoria recomendada):**
   * Adicionar ordenação consistente dos serviços vindos do Wix (ex.: Corte → Combos → Barba → Tratamentos) e proteção contra seleção simultânea de um combo + item redundante contido nele (ex.: impedir marcar `Cabelo + Barba` junto com `Barba`).

---

## 9. Verificação Visual e Execução Local

### O que foi confirmado em execução local (`http://localhost:3000`)
* Servidor `next dev` (Next.js `16.4.2` Turbopack) iniciado localmente com `.env.local`.
* **`GET /api/bookings/test-connection`:** `connected: true`, retornando **20 serviços**, **5 recursos** (1 duplicado para Guilherme Oliveira) e **4 membros de equipe**.
* **`GET /api/bookings/services`:** `wixIntegrationPending: false`, retornando os 4 barbeiros com 14 serviços (Léo), 11 (Neymar), 13 (Hélio) e 12 (Guilherme).
* **`GET /api/bookings/slots`:**
  * `2026-12-02` (quarta-feira): retornou horários reais do Wix para os 4 barbeiros (Léo: 12 slots / 12 livres, `activeBookingsCount: 1`; Neymar/Hélio/Guilherme: 16 slots / 16 livres).
  * `2026-12-02` multi-serviço Léo (`Corte com Leo` + `Barba`): `isMultiService: true`, `totalDuration: 70`, 10 slots livres consecutivos (`08:40` → `09:50`).
  * `2026-12-06` (domingo): retornou `closed: true`, `closedReason: "A barbearia não abre aos domingos."`, `slots: []`.

### Análise de Responsividade Desktop vs Mobile (Confirmada no Código JSX/Tailwind)
* **Container do modal (`BookingModal.tsx`):** No mobile ocupa tela cheia (`w-full h-full rounded-none`), enquanto a partir de `sm` vira diálogo centralizado (`sm:h-auto sm:max-h-[92vh] sm:max-w-3xl md:max-w-4xl sm:rounded-3xl`).
* **Stepper (`BookingModal.tsx`):** Rótulos das etapas (`Barbeiro`, `Serviço`, `Data`, `Horário`, `Confirmação`) ficam ocultos no mobile (`hidden sm:block`), exibindo apenas os círculos numerados. Botão "Voltar" exibe apenas o ícone no mobile (`hidden sm:inline` no texto).
* **Etapa 1 (`Step1Barber.tsx`):** Grid de `2` colunas no mobile (`grid-cols-2`) e `4` colunas no desktop (`md:grid-cols-4`).
* **Etapa 2 (`Step2Service.tsx`):** Grid de `1` coluna no mobile (`grid-cols-1`) e `2` colunas a partir de `sm` (`sm:grid-cols-2`), com barra de resumo empilhada verticalmente no mobile (`flex-col sm:flex-row`) e rolagem interna (`max-h-[44vh] sm:max-h-[48vh]`).
* **Etapa 3 (`Step3Date.tsx`):** Dias usam `aspect-square` no mobile e `sm:aspect-auto sm:py-2.5` no desktop; o texto `"Fechado"` nos domingos só aparece a partir de `sm` (`hidden sm:inline`).
* **Etapa 4 (`Step4Time.tsx`):** Grade de horários com `2` colunas no mobile, `3` em `sm` e `4` em `md` (`grid-cols-2 sm:grid-cols-3 md:grid-cols-4`).
* **Etapa 5 (`Step5Confirm.tsx`):** Cards de Data/Horário/Duração e inputs do formulário empilham em `1` coluna no mobile e expandem para `3` e `2` colunas a partir de `sm`; inputs usam `text-base sm:text-sm` para evitar zoom automático no iOS Safari.

### Limitações Técnicas e Itens Não Verificados
* **Navegador visual (`chrome_devtools` MCP):** Não foi possível capturar screenshots nem percorrer visualmente os modais no Chrome porque o processo do Chrome com depuração remota (`DevToolsActivePort`) não estava ativo.
* **Bloqueio de login pré-modal:** Mesmo com o navegador ativo, um usuário sem sessão Wix Members é interceptado pelo `BookingAuthModal` antes da Etapa 1.
* **Submissão da Etapa 5:** Não foi disparada para não gerar agendamento real no Wix (`ENABLE_REAL_WIX_BOOKINGS=true` no `.env.local`).
* **Alerta do ambiente Next.js:** Durante a inicialização do `next dev`, o CLI informou que o Next.js `16.4.2` possui uma recomendação de atualização de segurança pendente (não executada nesta auditoria para preservar os arquivos do projeto).

---

## 10. Recomendações para Implementação Segura

1. **Alinhar primeiro o Wix Bookings (fonte oficial) e depois `src/data/barbers.ts`:** Como a criação da reserva (`create/route.ts`) lê o preço diretamente do `serviceId` no Wix, qualquer mudança de preço precisa ocorrer no catálogo do Wix Bookings primeiro, seguida pela atualização de `src/data/barbers.ts` e invalidação de cache (`/api/revalidate`).
2. **Manter serviços separados para preços exclusivos do Léo:** Como todos os serviços usam `rateType: "FIXED"` e `createBooking` não envia override de preço, a diferenciação de **R$ 75,00** para `Cabelo + Barba + Sobrancelha com Leo` vs **R$ 70,00** da equipe deve continuar usando dois `wixServiceId` distintos (`bc1b2625-...` exclusivo do Léo vs `27fa2a23-...` da equipe). Já `Cabelo + Barba`, caso seja R$ 60,00 igual para todos, pode tanto ter o preço de `f8b38ec2-...` ajustado para R$ 60,00 quanto ser consolidado no serviço único `5b84cd2e-...` (adicionando Léo ao `staffMemberIds`).
3. **Unificar a fonte de dados do `ChatbotWidget`, `wixAvailability.ts` e `create/route.ts`:** Eliminar leituras diretas de `BARBERS` estático onde já existe `getDynamicBarbers()`.
4. **Adicionar proteção anti-duplicação entre Combo e Serviço Avulso na Etapa 2:** Impedir ou alertar na UI quando o cliente tentar combinar um combo (ex.: `Cabelo + Barba`) com um componente já incluso nele (ex.: `Barba`).
5. **Executar testes em modo `dry-run` (`ENABLE_REAL_WIX_BOOKINGS=false` em ambiente de teste):** Validar todas as combinações de serviços dos 4 barbeiros até a tela `DRY_RUN_VALIDATED` antes de liberar em produção.
6. **Limpar recursos e nomes no Wix:** Revisar o 5º recurso duplicado (`1b59b0e0-...` GUILHERME OLIVEIRA) e os espaços extras no final de `"Platinado "` e `"Freestyle "`, além das descrições genéricas `"Subtitle"` / `"com o leo"` atualmente vindas do Wix.
