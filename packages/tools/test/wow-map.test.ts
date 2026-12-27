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
});
