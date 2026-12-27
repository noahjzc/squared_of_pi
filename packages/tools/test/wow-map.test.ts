import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { generateWowMap } from "../src/index.js";

function createTempWowRepo(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wow-map-test-"));
  const mainDir = path.join(tmp, "domain/src/main/kotlin/com/demo");
  const testDir = path.join(tmp, "domain/src/test/kotlin/com/demo");
  fs.mkdirSync(mainDir, { recursive: true });
  fs.mkdirSync(testDir, { recursive: true });

  fs.writeFileSync(
    path.join(mainDir, "OrderBoundedContext.kt"),
    [
      "package com.demo",
      "",
      '@BoundedContext(name = "order", description = "Order Context")',
      "object OrderBoundedContext",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(mainDir, "Order.kt"),
    [
      "package com.demo",
      "",
      "@AggregateRoot(ownership = Ownership.TENANT)",
      "class Order(private val state: OrderState) {",
      "    object Rejections {",
      '        @ErrorCode(description = "Already paid", status = 409)',
      '        const val ALREADY_PAID = "order-already-paid"',
      "    }",
      "",
      "    @OnCommand",
      "    fun onCreate(cmd: Command<CreateOrder>): Mono<OrderCreated> = TODO()",
      "",
      "    @OnCommand(produces = [OrderPaid::class, OrderRejected::class])",
      "    fun onPay(cmd: PayOrder): Decision = TODO()",
      "}",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(mainDir, "OrderState.kt"),
    [
      "package com.demo",
      "",
      "class OrderState(val id: String) {",
      "    @OnSourcing",
      "    fun onCreated(event: OrderCreated) {}",
      "",
      "    @OnSourcing",
      "    fun onPaid(event: OrderPaid) {}",
      "}",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(mainDir, "OrderSaga.kt"),
    [
      "package com.demo",
      "",
      "@Saga",
      "class OrderSaga {",
      "    @OnEvent",
      "    @Sends(derives = [ReserveInventory::class, NotifyCustomer::class])",
      "    fun onOrderCreated(event: StateTypedEvent<OrderState, OrderCreated>): CommandRequest<*> = TODO()",
      "",
      "    @OnCommitted",
      "    fun onInventoryReserved(event: InventoryReserved): CommandRequest<ConfirmOrder> = TODO()",
      "",
      "    @OnRejected",
      "    fun onReserveRejected(receipt: CommandRejected<ReserveInventory>) {",
      "        CommandRequest.of(CancelOrder(id = receipt.id))",
      "    }",
      "",
      "    @OnSchedule",
      "    @Sends(derives = [ExpirePendingOrder::class])",
      "    fun onTick() = TODO()",
      "}",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(mainDir, "OrderProjection.kt"),
    [
      "package com.demo",
      "",
      "@Projection",
      "class OrderProjection {",
      "    @OnEvent",
      "    fun onOrderPaid(event: OrderPaid) {}",
      "}",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(mainDir, "OrderReactor.kt"),
    [
      "package com.demo",
      "",
      "@Reactor",
      "class OrderReactor {",
      "    @OnEvent",
      "    fun onOrderCreated(event: DomainEvent<OrderCreated>) {}",
      "}",
    ].join("\n"),
  );

  // Should be ignored (under src/test)
  fs.writeFileSync(
    path.join(testDir, "FakeAggregate.kt"),
    "@AggregateRoot\nclass FakeTestAggregate\n",
  );

  return tmp;
}

describe("generateWowMap (Wow V10 Kotlin AST)", () => {
  it("extracts BoundedContext, AggregateRoot, State sourcing, Rejections, Saga, Projection, and Reactor", async () => {
    const tmp = createTempWowRepo();
    try {
      const res = await generateWowMap(tmp);
      assert.equal(res.contexts.length, 1);
      assert.equal(res.contexts[0]?.name, "order");

      assert.equal(res.aggregates.length, 1);
      const order = res.aggregates[0]!;
      assert.equal(order.name, "Order");
      assert.equal(order.stateClass, "OrderState");
      assert.deepEqual(
        order.commands.map((c) => [c.commandType, c.producedEvents]),
        [
          ["CreateOrder", ["OrderCreated"]],
          ["PayOrder", ["OrderPaid", "OrderRejected"]],
        ],
      );
      assert.deepEqual(
        order.sourcing.map((s) => s.eventType),
        ["OrderCreated", "OrderPaid"],
      );
      assert.deepEqual(
        order.rejections.map((r) => r.name),
        ["ALREADY_PAID"],
      );

      assert.equal(res.processors.length, 3);
      const saga = res.processors.find((p) => p.name === "OrderSaga")!;
      assert.equal(saga.kind, "Saga");
      assert.equal(saga.handlers.length, 4);
      assert.deepEqual(saga.handlers[0]?.dispatchedCommands, [
        "ReserveInventory",
        "NotifyCustomer",
      ]);
      assert.equal(saga.handlers[0]?.inputStateType, "OrderState");
      assert.equal(saga.handlers[0]?.inputType, "OrderCreated");
      assert.equal(saga.handlers[1]?.trigger, "@OnCommitted");
      assert.deepEqual(saga.handlers[1]?.dispatchedCommands, ["ConfirmOrder"]);
      assert.equal(saga.handlers[2]?.trigger, "@OnRejected");
      assert.deepEqual(saga.handlers[2]?.dispatchedCommands, ["CancelOrder"]);
      assert.equal(saga.handlers[3]?.trigger, "@OnSchedule");
      assert.deepEqual(saga.handlers[3]?.dispatchedCommands, [
        "ExpirePendingOrder",
      ]);

      // Must ignore src/test/
      assert.doesNotMatch(res.text, /FakeTestAggregate/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports focus, aggregate filtering, and rejects path traversal", async () => {
    const tmp = createTempWowRepo();
    try {
      const aggsOnly = await generateWowMap(tmp, { focus: "aggregates" });
      assert.match(aggsOnly.text, /## Aggregates/);
      assert.doesNotMatch(aggsOnly.text, /## Sagas & Processors/);

      const filtered = await generateWowMap(tmp, { aggregate: "order" });
      assert.equal(filtered.aggregates.length, 1);
      assert.equal(filtered.processors.length, 3);

      const noMatch = await generateWowMap(tmp, { aggregate: "nonexistent" });
      assert.equal(noMatch.aggregates.length, 0);
      assert.equal(noMatch.processors.length, 0);

      await assert.rejects(
        () => generateWowMap(tmp, { path: "../escape" }),
        /escapes workspace root/,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("traces cross-service event, command, and aggregate causal flows", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wow-map-xsvc-"));
    const tradingDir = path.join(tmp, "Trading/domain/src/main/kotlin/com/demo");
    const financeDir = path.join(tmp, "Finance/domain/src/main/kotlin/com/demo");
    fs.mkdirSync(tradingDir, { recursive: true });
    fs.mkdirSync(financeDir, { recursive: true });

    try {
      fs.writeFileSync(
        path.join(tradingDir, "TradeOrder.kt"),
        [
          "@AggregateRoot",
          "class TradeOrder(private val state: TradeOrderState) {",
          "    @OnCommand",
          "    fun onSubmit(cmd: SubmitTradeOrder): OrderSubmitted = TODO()",
          "}",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(tradingDir, "TradeOrderState.kt"),
        [
          "class TradeOrderState(val id: String) {",
          "    @OnSourcing",
          "    fun onSubmitted(event: OrderSubmitted) {}",
          "}",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(financeDir, "SalesBillingSaga.kt"),
        [
          "@Saga",
          "class SalesBillingSaga {",
          "    @OnEvent",
          "    @Sends(derives = [CreateSalesBilling::class])",
          "    fun onOrderSubmitted(event: DomainEvent<OrderSubmitted>): CommandRequest<*> = TODO()",
          "}",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(financeDir, "SalesBilling.kt"),
        [
          "@AggregateRoot",
          "class SalesBilling(private val state: SalesBillingState) {",
          "    @OnCommand",
          "    fun onCreate(cmd: CreateSalesBilling): SalesBillingCreated = TODO()",
          "}",
        ].join("\n"),
      );

      // 1. Cross-service aggregate filter links Trading TradeOrder + Finance SalesBillingSaga
      const aggRes = await generateWowMap(tmp, { aggregate: "TradeOrder" });
      assert.equal(aggRes.aggregates.length, 1);
      assert.equal(aggRes.aggregates[0]?.name, "TradeOrder");
      assert.equal(aggRes.processors.length, 1);
      assert.equal(aggRes.processors[0]?.name, "SalesBillingSaga");

      // 2. Event trace links Producer, State Sourcing, and Cross-Service Consumer
      const evRes = await generateWowMap(tmp, { event: "OrderSubmitted" });
      assert.match(evRes.text, /## Producers \(1\)/);
      assert.match(evRes.text, /\[TradeOrder\] SubmitTradeOrder -> OrderSubmitted/);
      assert.match(evRes.text, /## State Sourcing \(1\)/);
      assert.match(evRes.text, /\[TradeOrderState\] OrderSubmitted/);
      assert.match(evRes.text, /## Consumers — Cross-Service Sagas & Processors \(1\)/);
      assert.match(
        evRes.text,
        /\[Saga\] SalesBillingSaga: @OnEvent OrderSubmitted -> \[CreateSalesBilling\]/,
      );

      // 3. Command trace links Dispatcher and Handler
      const cmdRes = await generateWowMap(tmp, { command: "CreateSalesBilling" });
      assert.match(cmdRes.text, /## Dispatchers — Sagas & Processors \(1\)/);
      assert.match(cmdRes.text, /SalesBillingSaga.*CreateSalesBilling/);
      assert.match(cmdRes.text, /## Handlers — AggregateRoots \(1\)/);
      assert.match(cmdRes.text, /\[SalesBilling\] CreateSalesBilling -> SalesBillingCreated/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prunes unrelated BoundedContexts in filtered mode and extracts server-layer components", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wow-map-srv-"));
    const financeDomain = path.join(tmp, "Finance/domain/src/main/kotlin/com/demo");
    const financeServer = path.join(tmp, "Finance/server/src/main/kotlin/com/demo");
    const unrelatedDomain = path.join(tmp, "Unrelated/domain/src/main/kotlin/com/other");
    fs.mkdirSync(financeDomain, { recursive: true });
    fs.mkdirSync(financeServer, { recursive: true });
    fs.mkdirSync(unrelatedDomain, { recursive: true });

    try {
      fs.writeFileSync(
        path.join(financeDomain, "FinanceBoundedContext.kt"),
        '@BoundedContext(name = "finance")\ninterface FinanceBoundedContext\n',
      );
      fs.writeFileSync(
        path.join(unrelatedDomain, "UnrelatedBoundedContext.kt"),
        '@BoundedContext(name = "unrelated")\ninterface UnrelatedBoundedContext\n',
      );
      fs.writeFileSync(
        path.join(financeDomain, "CreditAccount.kt"),
        "@AggregateRoot\nclass CreditAccount {\n  @OnCommand\n  fun onOpen(cmd: OpenCredit): CreditOpened = TODO()\n}\n",
      );
      fs.writeFileSync(
        path.join(financeServer, "CreditController.kt"),
        [
          "@RestController",
          '@RequestMapping("/tenant/{tenantId}/credit")',
          "class CreditController {",
          '  @GetMapping("/profile/{id}")',
          "  fun profile(): String = \"\"",
          '  @PostMapping("/preview")',
          "  fun preview(): String = \"\"",
          "}",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(financeServer, "CrmClient.kt"),
        [
          '@CoApi(baseUrl = "http://crm")',
          "interface CrmClient {",
          '  @GetExchange("/customers/{id}")',
          "  fun getCustomer(): String",
          "}",
        ].join("\n"),
      );
      fs.writeFileSync(
        path.join(financeServer, "TenantTransformers.kt"),
        [
          "@Configuration",
          "class TenantTransformers {",
          "  @Bean",
          "  fun quotaId(): CommandTransformer = TODO()",
          "}",
          "class CustomIdTransformer : CommandTransformer",
          "class NightlySync {",
          '  @Scheduled(cron = "0 0 2 * * *")',
          "  fun syncAll() {}",
          "}",
        ].join("\n"),
      );

      // Filtered aggregate mode must exclude UnrelatedBoundedContext
      const aggRes = await generateWowMap(tmp, { aggregate: "CreditAccount" });
      assert.match(aggRes.text, /FinanceBoundedContext/);
      assert.doesNotMatch(aggRes.text, /UnrelatedBoundedContext/);

      // Server focus extracts REST controllers, CoApi clients, CommandTransformers, and Schedulers
      const srvRes = await generateWowMap(tmp, { focus: "server" });
      assert.match(srvRes.text, /## Server Layer \(5\/5\)/);
      assert.match(srvRes.text, /\[RestController\] CreditController \(\/tenant\/\{tenantId\}\/credit\)/);
      assert.match(srvRes.text, /GET \/profile\/\{id\} -> profile/);
      assert.match(srvRes.text, /POST \/preview -> preview/);
      assert.match(srvRes.text, /\[HttpClient\] CrmClient \(http:\/\/crm\)/);
      assert.match(srvRes.text, /GET \/customers\/\{id\} -> getCustomer/);
      assert.match(srvRes.text, /\[CommandTransformer\] TenantTransformers/);
      assert.match(srvRes.text, /\[CommandTransformer\] CustomIdTransformer/);
      assert.match(srvRes.text, /\[Scheduler\] NightlySync/);
      assert.doesNotMatch(srvRes.text, /UnrelatedBoundedContext/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
