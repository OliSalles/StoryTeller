import { eq, and, or, desc, gte, inArray, lte, sql } from "drizzle-orm";
import {
  subscriptionPlans,
  subscriptions,
  payments,
  features,
  users,
  InsertSubscription,
  InsertPayment,
} from "../drizzle/schema";
import { getDb } from "./db";

// ============ SUBSCRIPTION PLANS ============

export async function getAllPlans() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true));
}

export async function getPlanById(planId: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, planId)).limit(1);
  return result[0] || null;
}

export async function getPlanByName(name: string) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.name, name)).limit(1);
  return result[0] || null;
}

// ============ SUBSCRIPTIONS ============

/** Assinaturas ativas ou em trial dos usuários informados, com o plano (para o plano efetivo da empresa) */
export async function getEntitledSubscriptionsWithPlan(userIds: number[]) {
  const db = await getDb();
  if (!db || userIds.length === 0) return [];

  return db
    .select({
      subscription: subscriptions,
      plan: subscriptionPlans,
    })
    .from(subscriptions)
    .leftJoin(subscriptionPlans, eq(subscriptions.planId, subscriptionPlans.id))
    .where(
      and(
        inArray(subscriptions.userId, userIds),
        or(eq(subscriptions.status, "active"), eq(subscriptions.status, "trialing"))
      )
    )
    .orderBy(desc(subscriptions.createdAt));
}

/** Dos usuários informados, os que são admin do sistema (users.role = 'admin') */
export async function getAdminUserIds(userIds: number[]): Promise<number[]> {
  const db = await getDb();
  if (!db || userIds.length === 0) return [];

  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, userIds), eq(users.role, "admin")));
  return rows.map((r) => r.id);
}

/** Plano mais alto ativo: o Business; se não existir, o de maior preço mensal */
export async function getTopPlan() {
  const byName = await getPlanByName("business");
  if (byName && byName.isActive !== false) return byName;
  const plans = await getAllPlans();
  return plans.sort((a, b) => (b.priceMonthly ?? 0) - (a.priceMonthly ?? 0))[0] ?? null;
}

export async function getActiveSubscription(userId: number) {
  const db = await getDb();
  if (!db) return null;
  
  const result = await db
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.userId, userId),
        or(
          eq(subscriptions.status, "active"),
          eq(subscriptions.status, "trialing")
        )
      )
    )
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);
  
  return result[0] || null;
}

/** Assinatura ativa de maior preço. Sem assinatura ativa, a página mostra o plano gratuito. */
export async function getSubscriptionWithPlan(userId: number) {
  const rows = await getEntitledSubscriptionsWithPlan([userId]);
  if (rows.length === 0) return null;
  return rows.reduce((best, row) =>
    (row.plan?.priceMonthly ?? -1) > (best.plan?.priceMonthly ?? -1) ? row : best
  );
}

const BUSINESS_GRANT_FLAG = "grant_business_existing_users_2026_12_11";

/**
 * Cria a assinatura Business, sem cobrança, só para as contas que já existiam
 * quando a liberação foi registrada. Cadastros posteriores não recebem.
 */
export async function grantBusinessToExistingUsersOnce() {
  const db = await getDb();
  if (!db) return;

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS app_flags (
      name text PRIMARY KEY,
      applied_at timestamp NOT NULL DEFAULT NOW()
    )
  `);

  const plan = await getPlanByName("business");
  if (!plan) {
    console.warn("[Auto-Migrate] Plano Business não encontrado; a liberação fica para a próxima subida");
    return;
  }

  const flagged = await db.execute(sql`SELECT applied_at FROM app_flags WHERE name = ${BUSINESS_GRANT_FLAG}`);
  let appliedAt = (flagged.rows as { applied_at: Date }[])[0]?.applied_at;
  if (!appliedAt) {
    const inserted = await db.execute(
      sql`INSERT INTO app_flags (name, applied_at) VALUES (${BUSINESS_GRANT_FLAG}, NOW()) RETURNING applied_at`
    );
    appliedAt = (inserted.rows as { applied_at: Date }[])[0]?.applied_at;
  }
  if (!appliedAt) return;

  const eligible = await db
    .select({ id: users.id })
    .from(users)
    .where(lte(users.createdAt, new Date(appliedAt)));
  const entitled = await getEntitledSubscriptionsWithPlan(eligible.map((u) => u.id));
  const covered = new Set(
    entitled
      .filter((row) => (row.plan?.priceMonthly ?? -1) >= (plan.priceMonthly ?? 0))
      .map((row) => row.subscription.userId)
  );

  const start = new Date();
  const end = new Date(start);
  end.setFullYear(end.getFullYear() + 10);
  let granted = 0;
  for (const user of eligible) {
    if (covered.has(user.id)) continue;
    await createSubscription({
      userId: user.id,
      planId: plan.id,
      status: "active",
      billingCycle: "yearly",
      currentPeriodStart: start,
      currentPeriodEnd: end,
      cancelAtPeriodEnd: false,
      tokensUsedThisPeriod: 0,
    });
    granted++;
  }

  console.log(
    `[Auto-Migrate] Business de teste: ${granted} assinatura(s) criada(s) para contas anteriores a ${new Date(appliedAt).toISOString()}`
  );
}

export async function createSubscription(data: InsertSubscription) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db.insert(subscriptions).values(data);
  const result = await db.select().from(subscriptions).where(eq(subscriptions.userId, data.userId)).orderBy(desc(subscriptions.id)).limit(1);
  return result[0];
}

export async function updateSubscription(subscriptionId: number, data: Partial<InsertSubscription>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db
    .update(subscriptions)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(subscriptions.id, subscriptionId));
}

export async function updateSubscriptionByStripeId(stripeSubscriptionId: string, data: Partial<InsertSubscription>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db
    .update(subscriptions)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
}

export async function cancelSubscription(subscriptionId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db
    .update(subscriptions)
    .set({ status: "canceled", updatedAt: new Date() })
    .where(eq(subscriptions.id, subscriptionId));
}

// ============ USAGE TRACKING ============

export async function incrementTokenUsage(userId: number, tokens: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  const subscription = await getActiveSubscription(userId);
  if (!subscription) return; // Free plan, no tracking needed
  
  await db
    .update(subscriptions)
    .set({
      tokensUsedThisPeriod: (subscription.tokensUsedThisPeriod ?? 0) + tokens,
      updatedAt: new Date(),
    })
    .where(eq(subscriptions.id, subscription.id));
}

export async function resetPeriodUsage(subscriptionId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db
    .update(subscriptions)
    .set({
      tokensUsedThisPeriod: 0,
      updatedAt: new Date(),
    })
    .where(eq(subscriptions.id, subscriptionId));
}

// Count features created this month (for Free plan)
export async function countFeaturesThisMonth(userId: number) {
  const db = await getDb();
  if (!db) return 0;
  
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);
  
  const result = await db
    .select()
    .from(features)
    .where(
      and(
        eq(features.userId, userId),
        gte(features.createdAt, startOfMonth)
      )
    );
  
  return result.length;
}

// ============ PAYMENTS ============

export async function createPayment(data: InsertPayment) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db.insert(payments).values(data);
}

export async function getPaymentsBySubscription(subscriptionId: number) {
  const db = await getDb();
  if (!db) return [];
  
  return db
    .select()
    .from(payments)
    .where(eq(payments.subscriptionId, subscriptionId))
    .orderBy(desc(payments.createdAt));
}

export async function getPaymentsByUser(userId: number) {
  const db = await getDb();
  if (!db) return [];
  
  const result = await db
    .select({
      payment: payments,
      subscription: subscriptions,
      plan: subscriptionPlans,
    })
    .from(payments)
    .leftJoin(subscriptions, eq(payments.subscriptionId, subscriptions.id))
    .leftJoin(subscriptionPlans, eq(subscriptions.planId, subscriptionPlans.id))
    .where(eq(subscriptions.userId, userId))
    .orderBy(desc(payments.createdAt));
  
  return result;
}

// ============ SUBSCRIPTION BY STRIPE ID ============

export async function getSubscriptionByStripeId(stripeSubscriptionId: string) {
  const db = await getDb();
  if (!db) return null;
  
  const result = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId))
    .limit(1);
  
  return result[0] || null;
}







