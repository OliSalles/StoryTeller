import { eq, desc, and, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pkg from 'pg';
const { Pool } = pkg;
import {
  InsertUser,
  users,
  llmConfigs,
  InsertLlmConfig,
  jiraConfigs,
  InsertJiraConfig,
  azureDevOpsConfigs,
  InsertAzureDevOpsConfig,
  azureDevOpsCredentials,
  azureDevOpsProjects,
  features,
  InsertFeature,
  userStories,
  InsertUserStory,
  acceptanceCriteria,
  InsertAcceptanceCriterion,
  tasks,
  InsertTask,
  executionLogs,
  InsertExecutionLog,
  tokenUsage,
  InsertTokenUsage,
  passwordResetTokens,
} from "../drizzle/schema";
import { ENV } from './_core/env';

let _db: ReturnType<typeof drizzle> | null = null;
let _pool: typeof Pool.prototype | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db) {
    const dbUrl = process.env.DATABASE_URL || ENV.databaseUrl;
    
    if (!dbUrl) {
      console.warn("[Database] DATABASE_URL not found in env");
      return null;
    }
    
    try {
      console.log("[Database] Connecting with URL:", dbUrl.replace(/:[^:@]+@/, ':***@')); // Hide password
      _pool = new Pool({
        connectionString: dbUrl,
      });
      _db = drizzle(_pool);
      console.log("[Database] Connection established successfully");
    } catch (error) {
      console.error("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

export async function upsertUser(user: Partial<InsertUser> & {email: string}): Promise<void>;
export async function upsertUser(user: Partial<InsertUser> & {openId: string}): Promise<void>;
export async function upsertUser(user: Partial<InsertUser>): Promise<void> {
  // Validar que pelo menos email ou openId está presente
  if (!user.email && !user.openId) {
    throw new Error("User email or openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    // Se for atualização apenas (sem criar novo), buscar usuário existente
    if (!user.name && !user.password && user.email) {
      const existingUser = await getUserByEmail(user.email);
      if (existingUser) {
        // Apenas atualizar campos fornecidos
        const updateData: any = {};
        if (user.lastSignedIn !== undefined) updateData.lastSignedIn = user.lastSignedIn;
        if (user.role !== undefined) updateData.role = user.role;
        if (user.loginMethod !== undefined) updateData.loginMethod = user.loginMethod;
        
        if (Object.keys(updateData).length > 0) {
          await db.update(users)
            .set(updateData)
            .where(eq(users.email, user.email));
        }
        return;
      }
    }

    // Criar ou atualizar com todos os campos
    const values: any = {};
    const updateSet: Record<string, unknown> = {};

    if (user.email) {
      values.email = user.email;
    }
    if (user.openId) {
      values.openId = user.openId;
      updateSet.openId = user.openId;
    }
    if (user.name) {
      values.name = user.name;
      updateSet.name = user.name;
    }
    if (user.password) {
      values.password = user.password;
      updateSet.password = user.password;
    }
    if (user.loginMethod !== undefined) {
      values.loginMethod = user.loginMethod;
      updateSet.loginMethod = user.loginMethod;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    }
    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    // Usar email como target do conflict (chave única principal)
    await db.insert(users).values(values).onConflictDoUpdate({
      target: users.email,
      set: updateSet,
    });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}

export async function getUserByEmail(email: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  try {
    const normalizedEmail = email.trim().toLowerCase();
    const result = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${normalizedEmail}`)
      .limit(1);
    return result.length > 0 ? result[0] : undefined;
  } catch (error) {
    console.error("[Database] Error in getUserByEmail:", error);
    console.error("[Database] Email:", email);
    console.error("[Database] DATABASE_URL:", process.env.DATABASE_URL ? "SET" : "NOT SET");
    throw error;
  }
}

export async function getUserById(id: number) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.id, id)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}

export async function createUser(user: { email: string; password: string; name: string }) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const result = await db.insert(users).values({
    email: user.email.trim().toLowerCase(),
    password: user.password,
    name: user.name,
    loginMethod: "local",
    lastSignedIn: new Date(),
  }).returning({ id: users.id });

  return result[0]?.id;
}

// LLM Config queries - Global configuration (admin only)
export async function getGlobalLlmConfig() {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(llmConfigs).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function upsertGlobalLlmConfig(config: Omit<InsertLlmConfig, 'userId'>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  const existing = await getGlobalLlmConfig();
  
  if (existing) {
    await db.update(llmConfigs)
      .set({ ...config, updatedAt: new Date() })
      .where(eq(llmConfigs.id, existing.id));
    return getGlobalLlmConfig();
  } else {
    await db.insert(llmConfigs).values(config);
    return getGlobalLlmConfig();
  }
}

// Jira Config queries
export async function getJiraConfigByUserId(userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(jiraConfigs).where(eq(jiraConfigs.userId, userId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function upsertJiraConfig(config: InsertJiraConfig) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  const existing = await getJiraConfigByUserId(config.userId);
  
  if (existing) {
    await db.update(jiraConfigs)
      .set({ ...config, updatedAt: new Date() })
      .where(eq(jiraConfigs.userId, config.userId));
    return getJiraConfigByUserId(config.userId);
  } else {
    await db.insert(jiraConfigs).values(config);
    return getJiraConfigByUserId(config.userId);
  }
}

// Feature queries
export async function createFeature(feature: InsertFeature) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(features).values(feature);
  const result = await db.select().from(features).where(eq(features.userId, feature.userId)).orderBy(desc(features.id)).limit(1);
  return result[0]?.id ?? 0;
}

export async function getFeaturesByUserId(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(features).where(eq(features.userId, userId)).orderBy(desc(features.createdAt));
}

export async function getFeatureById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(features).where(eq(features.id, id)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function updateFeature(id: number, data: Partial<InsertFeature>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(features).set({ ...data, updatedAt: new Date() }).where(eq(features.id, id));
  return getFeatureById(id);
}

// User Story queries
export async function createUserStory(story: InsertUserStory) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(userStories).values(story);
  const result = await db.select().from(userStories).where(eq(userStories.featureId, story.featureId)).orderBy(desc(userStories.id)).limit(1);
  return result[0]?.id ?? 0;
}

export async function getUserStoriesByFeatureId(featureId: number) {
  const db = await getDb();
  if (!db) return [];
  
  // Get all user stories for this feature
  const stories = await db
    .select()
    .from(userStories)
    .where(eq(userStories.featureId, featureId))
    .orderBy(userStories.orderIndex);
  
  // For each story, get its acceptance criteria and tasks
  const storiesWithDetails = await Promise.all(
    stories.map(async (story) => {
      const criteria = await db
        .select()
        .from(acceptanceCriteria)
        .where(eq(acceptanceCriteria.userStoryId, story.id));
      
      const storyTasks = await db
        .select()
        .from(tasks)
        .where(eq(tasks.userStoryId, story.id))
        .orderBy(tasks.orderIndex);
      
      return {
        ...story,
        acceptanceCriteria: criteria,
        tasks: storyTasks,
      };
    })
  );
  
  return storiesWithDetails;
}

export async function updateUserStory(id: number, data: Partial<InsertUserStory>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(userStories).set({ ...data, updatedAt: new Date() }).where(eq(userStories.id, id));
}

export async function updateAcceptanceCriterion(id: number, criterion: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(acceptanceCriteria).set({ criterion }).where(eq(acceptanceCriteria.id, id));
}

// Acceptance Criteria queries
export async function createAcceptanceCriterion(criterion: InsertAcceptanceCriterion) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(acceptanceCriteria).values(criterion);
  const result = await db.select().from(acceptanceCriteria).where(eq(acceptanceCriteria.userStoryId, criterion.userStoryId)).orderBy(desc(acceptanceCriteria.id)).limit(1);
  return result[0]?.id ?? 0;
}

export async function getAcceptanceCriteriaByStoryId(userStoryId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(acceptanceCriteria).where(eq(acceptanceCriteria.userStoryId, userStoryId)).orderBy(acceptanceCriteria.orderIndex);
}

// Azure DevOps configuration functions
export async function getAzureDevOpsConfigByUserId(userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(azureDevOpsConfigs).where(eq(azureDevOpsConfigs.userId, userId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function upsertAzureDevOpsConfig(config: InsertAzureDevOpsConfig) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const existing = await getAzureDevOpsConfigByUserId(config.userId);
  
  if (existing) {
    await db.update(azureDevOpsConfigs)
      .set({
        organization: config.organization,
        project: config.project,
        pat: config.pat,
        defaultArea: config.defaultArea,
        defaultIteration: config.defaultIteration,
        defaultState: config.defaultState,
        defaultBoard: config.defaultBoard,
        defaultColumn: config.defaultColumn,
        defaultSwimlane: config.defaultSwimlane,
        updatedAt: new Date(),
      })
      .where(eq(azureDevOpsConfigs.userId, config.userId));
    return await getAzureDevOpsConfigByUserId(config.userId);
  } else {
    await db.insert(azureDevOpsConfigs).values(config);
    return await getAzureDevOpsConfigByUserId(config.userId);
  }
}

// Delete functions for refinement
export async function deleteUserStoriesByFeatureId(featureId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  // First get all stories to delete their criteria
  const stories = await getUserStoriesByFeatureId(featureId);
  for (const story of stories) {
    await db.delete(acceptanceCriteria).where(eq(acceptanceCriteria.userStoryId, story.id));
  }
  
  // Then delete the stories
  await db.delete(userStories).where(eq(userStories.featureId, featureId));
}

export async function deleteAcceptanceCriteriaByStoryId(userStoryId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(acceptanceCriteria).where(eq(acceptanceCriteria.userStoryId, userStoryId));
}

// Task queries
export async function createTask(task: InsertTask) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(tasks).values(task);
  const result = await db.select().from(tasks).where(eq(tasks.userStoryId, task.userStoryId)).orderBy(desc(tasks.id)).limit(1);
  return result[0]?.id ?? 0;
}

export async function getTasksByStoryId(userStoryId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(tasks).where(eq(tasks.userStoryId, userStoryId)).orderBy(tasks.orderIndex);
}

export async function deleteTasksByStoryId(userStoryId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(tasks).where(eq(tasks.userStoryId, userStoryId));
}

// Execution Logs functions
export async function createExecutionLog(log: InsertExecutionLog) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(executionLogs).values(log).returning({ id: executionLogs.id });
  return result[0]?.id ?? 0;
}

export async function updateExecutionLog(id: number, updates: Partial<InsertExecutionLog>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(executionLogs).set(updates).where(eq(executionLogs.id, id));
}

export async function getExecutionLogsByUserId(userId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(executionLogs).where(eq(executionLogs.userId, userId)).orderBy(desc(executionLogs.createdAt));
}

export async function getExecutionLogById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(executionLogs).where(eq(executionLogs.id, id)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getActiveExecutionByUserId(userId: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(executionLogs)
    .where(and(
      eq(executionLogs.userId, userId),
      or(
        eq(executionLogs.status, "started"),
        eq(executionLogs.status, "processing")
      )
    ))
    .orderBy(desc(executionLogs.createdAt))
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

export async function deleteFeature(featureId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  // Delete feature (cascade will automatically delete related stories and tasks)
  await db.delete(features).where(eq(features.id, featureId));
}

// Token usage queries
export async function createTokenUsage(usage: InsertTokenUsage) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(tokenUsage).values(usage);
}

export async function getTokenUsageByUserId(userId: number, startDate?: Date, endDate?: Date) {
  const db = await getDb();
  if (!db) return [];
  
  let query = db.select().from(tokenUsage).where(eq(tokenUsage.userId, userId));
  
  // Adicionar filtros de data se fornecidos
  if (startDate && endDate) {
    query = query.where(
      and(
        eq(tokenUsage.userId, userId),
        // @ts-ignore - drizzle typing issue with date comparison
        desc(tokenUsage.createdAt)
      )
    );
  }
  
  return query.orderBy(desc(tokenUsage.createdAt));
}

export async function getTokenUsageStats(userId: number, days: number = 30) {
  const db = await getDb();
  if (!db) return { totalTokens: 0, totalCost: 0, requests: 0 };
  
  // Buscar uso dos últimos N dias
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - days);
  
  const results = await db
    .select()
    .from(tokenUsage)
    .where(eq(tokenUsage.userId, userId))
    .orderBy(desc(tokenUsage.createdAt));
  
  // Filtrar por data manualmente (mais compatível)
  const filtered = results.filter(r => r.createdAt && r.createdAt >= cutoffDate);
  
  const totalTokens = filtered.reduce((sum, r) => sum + r.totalTokens, 0);
  const requests = filtered.length;
  
  // Estimativa de custo (baseado em gpt-4o-mini: $0.150 / 1M input tokens, $0.600 / 1M output tokens)
  const inputCost = filtered.reduce((sum, r) => sum + (r.promptTokens * 0.15 / 1000000), 0);
  const outputCost = filtered.reduce((sum, r) => sum + (r.completionTokens * 0.60 / 1000000), 0);
  const totalCost = inputCost + outputCost;
  
  return { totalTokens, totalCost, requests };
}

// Buscar tokens usados no mês atual (para plano free)
export async function getTokenUsageThisMonth(userId: number) {
  const db = await getDb();
  if (!db) return 0;
  
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);
  
  const results = await db
    .select()
    .from(tokenUsage)
    .where(eq(tokenUsage.userId, userId))
    .orderBy(desc(tokenUsage.createdAt));
  
  // Filtrar por data manualmente (início do mês)
  const filtered = results.filter(r => r.createdAt && r.createdAt >= startOfMonth);
  
  return filtered.reduce((sum, r) => sum + r.totalTokens, 0);
}

// Buscar tokens usados desde uma data específica (para períodos de assinatura)
export async function getTokenUsageSinceDate(userId: number, startDate: Date) {
  const db = await getDb();
  if (!db) return 0;
  
  const results = await db
    .select()
    .from(tokenUsage)
    .where(eq(tokenUsage.userId, userId))
    .orderBy(desc(tokenUsage.createdAt));
  
  // Filtrar por data manualmente
  const filtered = results.filter(r => r.createdAt && r.createdAt >= startDate);
  
  return filtered.reduce((sum, r) => sum + r.totalTokens, 0);
}

// ============================================
// Password Reset Functions
// ============================================

// Criar token de reset de senha
export async function createPasswordResetToken(userId: number, token: string, expiresAt: Date) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  const result = await db
    .insert(passwordResetTokens)
    .values({ userId, token, expiresAt })
    .returning();
  
  return result[0];
}

// Buscar token de reset válido
export async function getPasswordResetToken(token: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  const now = new Date();
  const result = await db
    .select()
    .from(passwordResetTokens)
    .where(
      and(
        eq(passwordResetTokens.token, token),
        eq(passwordResetTokens.used, false)
      )
    )
    .limit(1);
  
  if (result.length === 0) return null;
  
  const resetToken = result[0];
  
  // Verificar se expirou
  if (resetToken.expiresAt < now) return null;
  
  return resetToken;
}

// Marcar token como usado
export async function markPasswordResetTokenAsUsed(tokenId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db
    .update(passwordResetTokens)
    .set({ used: true })
    .where(eq(passwordResetTokens.id, tokenId));
}

// Invalidar todos os tokens de reset de um usuário
export async function invalidateUserPasswordResetTokens(userId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db
    .update(passwordResetTokens)
    .set({ used: true })
    .where(eq(passwordResetTokens.userId, userId));
}

// Atualizar senha do usuário
export async function updateUserPassword(userId: number, hashedPassword: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  
  await db
    .update(users)
    .set({ password: hashedPassword, updatedAt: new Date() })
    .where(eq(users.id, userId));
}
