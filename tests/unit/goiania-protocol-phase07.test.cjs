const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GoianiaDueDateResolverService
} = require("../../providers/goiania/dist/index.js");

function createRuntimeStub() {
  const events = [];
  const metrics = [];

  return {
    events,
    metrics,
    async emitEvent(_context, input) {
      events.push(input);
    },
    async recordMetric(metricName) {
      metrics.push(metricName);
    }
  };
}

function toIsoDate(value) {
  return value.toISOString().slice(0, 10);
}

function nextBusinessDays(count) {
  const cursor = new Date();
  cursor.setHours(12, 0, 0, 0);
  const dates = [];

  while (dates.length < count) {
    cursor.setDate(cursor.getDate() + 1);
    const day = cursor.getDay();
    if (day === 0 || day === 6) {
      continue;
    }
    dates.push(toIsoDate(cursor));
  }

  return dates;
}

test("GoianiaDueDateResolverService selects the first future business day", async () => {
  const runtime = createRuntimeStub();
  const service = new GoianiaDueDateResolverService(runtime);
  const availableDates = nextBusinessDays(3);

  const selection = await service.resolve(
    {
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      providerId: "provider-1",
      providerCode: "goiania",
      municipalRegistration: "1234567",
      correlationId: "corr-1",
      retryCount: 0
    },
    {
      availableDates,
      metadata: {
        goianiaDueDateMode: "recon_only",
        allowLocalDueDateFallback: true
      }
    }
  );

  assert.equal(selection.selectedDate, availableDates[0].split("-").reverse().join("/"));
  assert.equal(selection.selectionStrategy, "FIRST_AVAILABLE_BUSINESS_DAY");
  assert.deepEqual(runtime.metrics, ["due_date_selected_total"]);
});

test("GoianiaDueDateResolverService falls back to next local business day when service data is absent", async () => {
  const runtime = createRuntimeStub();
  const service = new GoianiaDueDateResolverService(runtime);

  const fallback = service.computeNextBusinessDay(new Date("2026-05-29T12:00:00Z"));
  assert.equal(fallback, "01/06/2026");

  const selection = await service.resolve(
    {
      consultationId: "consultation-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      providerId: "provider-1",
      providerCode: "goiania",
      municipalRegistration: "1234567",
      correlationId: "corr-1",
      retryCount: 0
    },
    {
      availableDates: [],
      metadata: {
        goianiaDueDateMode: "recon_only",
        allowLocalDueDateFallback: true
      }
    }
  );

  assert.equal(selection.source, "LOCAL_FALLBACK");
  assert.equal(selection.fallbackApplied, true);
  assert.deepEqual(runtime.metrics, ["due_date_fallback_total"]);
});
