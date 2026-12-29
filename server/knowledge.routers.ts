import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { tenantProcedure, router } from "./_core/trpc";
import * as knowledgeDb from "./knowledge-db";
import { processKnowledgeSource } from "./_core/ingestion";
import { writeFile, mkdir } from "fs/promises";
import path from "path";
import { nanoid } from "nanoid";

import { encryptSecret } from "./_core/secret-box";
import { parseGithubRepo } from "./_core/code-chunker";
import { canManageCompany } from "./_core/tenant-guard";
import {
  CompanySettingsUnavailableError,
  getCompanySettings,
  techDebtGloballyDisabled,
  updateCompanySettings,
} from "./_core/company-settings";

/** Remove segredos (token criptografado) antes de devolver a fonte ao cliente */
export function sanitizeSourceMetadata<T extends { metadata?: unknown }>(source: T): T {
  const meta = source.metadata as Record<string, unknown> | null | undefined;
  if (!meta || typeof meta !== "object" || !("tokenEnc" in meta)) return source;
  const { tokenEnc, ...rest } = meta;
  return { ...source, metadata: { ...rest, hasToken: Boolean(tokenEnc) } };
}

type ManageCtx = Parameters<typeof canManageCompany>[0];

const isCompanyManager = (ctx: ManageCtx) => canManageCompany(ctx);

/** Só administradores da empresa alteram a base; membros consultam */
function assertCanManageKnowledge(ctx: ManageCtx) {
  if (!canManageCompany(ctx)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Só administradores da empresa podem alterar a base de conhecimento" });
  }
}

const gitRepoUrlSchema = z
  .string()
  .trim()
  .min(3, "Informe a URL do repositório")
  .max(500)
  .refine(
    (v) => /^https:\/\/[\w.-]+\/[\w./-]+$/i.test(v) || parseGithubRepo(v) !== null,
    "Use uma URL https do repositório, por exemplo https://github.com/empresa/projeto"
  );

// Upload directory for knowledge files
const UPLOAD_DIR = process.env.UPLOAD_DIR || "/tmp/storyteller-uploads";

export const knowledgeRouter = router({
  /**
   * Configurações da base para a empresa ativa (flags de recursos)
   */
  getSettings: tenantProcedure.query(async ({ ctx }) => {
    const settings = await getCompanySettings(ctx.tenant.companyId);
    return {
      techDebtSection: settings.techDebtSection && !techDebtGloballyDisabled(),
      techDebtStored: settings.techDebtSection,
      globallyDisabled: techDebtGloballyDisabled(),
      available: settings.available,
      canManage: isCompanyManager(ctx),
      miroServerToken: Boolean(process.env.MIRO_ACCESS_TOKEN),
    };
  }),

  /**
   * Liga ou desliga a seção "Débitos técnicos e propostas de melhoria" no chat (admin/owner)
   */
  setTechDebtSection: tenantProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (!isCompanyManager(ctx)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Só administradores da empresa podem mudar essa configuração" });
      }
      try {
        const settings = await updateCompanySettings(ctx.tenant.companyId, { techDebtSection: input.enabled });
        return { techDebtSection: settings.techDebtSection };
      } catch (err) {
        if (err instanceof CompanySettingsUnavailableError) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: err.message });
        }
        throw err;
      }
    }),

  /**
   * Marca ou desmarca uma fonte como débitos técnicos e propostas de melhoria (admin/owner)
   */
  setSourceTechDebt: tenantProcedure
    .input(z.object({ sourceId: z.number(), techDebt: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (!isCompanyManager(ctx)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Só administradores da empresa podem marcar fontes" });
      }
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);
      if (!source || source.companyId !== ctx.tenant.companyId) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Fonte de conhecimento não encontrada" });
      }
      const meta = { ...((source.metadata ?? {}) as Record<string, unknown>) };
      if (input.techDebt) meta.category = knowledgeDb.TECH_DEBT_CATEGORY;
      else delete meta.category;
      await knowledgeDb.updateKnowledgeSource(input.sourceId, { metadata: meta });
      return { success: true };
    }),

  /**
   * Create a new knowledge source (upload placeholder)
   */
  createSource: tenantProcedure
    .input(
      z.object({
        name: z.string().min(1, "Nome é obrigatório"),
        type: z.enum(['code_repo', 'document', 'story', 'miro_board']),
        teamId: z.number().optional(),
        sourceUrl: z.string().optional(), // For Miro board URL
        /** Marca a fonte como material de débitos técnicos e propostas de melhoria */
        techDebt: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      const sourceId = await knowledgeDb.createKnowledgeSource({
        companyId: ctx.tenant.companyId,
        teamId: input.teamId || null,
        name: input.name,
        type: input.type,
        status: 'pending',
        sourceUrl: input.sourceUrl,
        createdBy: ctx.user.id,
        ...(input.techDebt ? { metadata: { category: knowledgeDb.TECH_DEBT_CATEGORY } } : {}),
      });
      
      return { sourceId };
    }),

  /**
   * Upload file for a knowledge source
   * NOTE: This is a simplified version. In production, you'd want to use proper file upload middleware
   */
  uploadFile: tenantProcedure
    .input(
      z.object({
        sourceId: z.number(),
        fileName: z.string(),
        fileContent: z.string(), // Base64 encoded file content
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      // Verify source exists and belongs to company
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);
      
      if (!source || source.companyId !== ctx.tenant.companyId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Fonte de conhecimento não encontrada",
        });
      }
      
      // Create upload directory if it doesn't exist
      await mkdir(UPLOAD_DIR, { recursive: true });
      
      // Generate unique file path
      const fileId = nanoid();
      const ext = path.extname(input.fileName);
      const filePath = path.join(UPLOAD_DIR, `${fileId}${ext}`);
      
      // Decode base64 and save file
      const fileBuffer = Buffer.from(input.fileContent, 'base64');
      await writeFile(filePath, fileBuffer);
      
      // Update source with file path (mantém a categoria, se já marcada)
      const category = (source.metadata as Record<string, unknown> | null)?.category;
      await knowledgeDb.updateKnowledgeSource(input.sourceId, {
        sourceUrl: filePath,
        metadata: {
          ...(typeof category === "string" ? { category } : {}),
          originalFileName: input.fileName,
          fileSize: fileBuffer.length,
          uploadedAt: new Date().toISOString(),
        },
      });
      
      return { success: true, filePath };
    }),

  /**
   * Start processing a knowledge source
   */
  processSource: tenantProcedure
    .input(z.object({ sourceId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      // Verify source exists and belongs to company
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);
      
      if (!source || source.companyId !== ctx.tenant.companyId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Fonte de conhecimento não encontrada",
        });
      }
      
      if (source.status !== 'pending') {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Esta fonte já foi processada ou está sendo processada",
        });
      }
      
      // Start processing in background (don't await)
      processKnowledgeSource(input.sourceId).catch((error) => {
        console.error(`[Knowledge] Failed to process source ${input.sourceId}:`, error);
      });
      
      return { success: true, message: "Processamento iniciado" };
    }),

  /**
   * Ingest existing user stories as knowledge
   */
  ingestStories: tenantProcedure
    .input(
      z.object({
        name: z.string().default("User Stories Existentes"),
        teamId: z.number().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      // Create source for stories
      const sourceId = await knowledgeDb.createKnowledgeSource({
        companyId: ctx.tenant.companyId,
        teamId: input.teamId || null,
        name: input.name,
        type: 'story',
        status: 'pending',
        createdBy: ctx.user.id,
        metadata: {
          ingestedAt: new Date().toISOString(),
        },
      });
      
      // Start processing
      processKnowledgeSource(sourceId).catch((error) => {
        console.error(`[Knowledge] Failed to ingest stories for source ${sourceId}:`, error);
      });
      
      return { sourceId, message: "Ingestão de stories iniciada" };
    }),

  /**
   * Importa work items de um projeto do Azure DevOps da empresa como fonte (admin/owner).
   * Usa a conexão Azure DevOps da empresa; o token nunca sai do servidor.
   */
  importAzureWorkItems: tenantProcedure
    .input(
      z.object({
        projectId: z.number(),
        areaPath: z.string().trim().max(300).optional(),
        iterationPath: z.string().trim().max(300).optional(),
        maxItems: z.number().int().min(1).max(5000).optional(),
        name: z.string().trim().max(200).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      const azure = await import("./azureDevOps-improved");
      const credentials = await azure.getCredentials(ctx.tenant.companyId);
      if (!credentials?.pat) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Configure a conexão com o Azure DevOps no detalhe da empresa antes de importar.",
        });
      }
      const project = await azure.getCompanyProject(ctx.tenant.companyId, input.projectId);
      if (!project) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Projeto do Azure DevOps não encontrado nesta empresa" });
      }

      const filters = [input.areaPath, input.iterationPath].filter(Boolean).join(" · ");
      const sourceId = await knowledgeDb.createKnowledgeSource({
        companyId: ctx.tenant.companyId,
        name: input.name || `Azure DevOps: ${project.name}${filters ? ` (${filters})` : ""}`,
        type: "story",
        status: "pending",
        createdBy: ctx.user.id,
        metadata: {
          kind: "azure",
          projectId: project.id,
          projectName: project.name,
          organization: credentials.organization,
          areaPath: input.areaPath || null,
          iterationPath: input.iterationPath || null,
          maxItems: input.maxItems ?? null,
        },
      });

      processKnowledgeSource(sourceId).catch((error) => {
        console.error(`[Knowledge] Falha ao importar work items do Azure (fonte ${sourceId}):`, error);
      });
      return { sourceId };
    }),

  /**
   * Exporta o texto indexado da base da empresa ativa. Qualquer membro pode baixar.
   * Não inclui tokens, embeddings nem metadados secretos.
   */
  exportBase: tenantProcedure.query(async ({ ctx }) => {
    const company = await knowledgeDb.getCompanyById(ctx.tenant.companyId);
    const sources = await knowledgeDb.getKnowledgeSourcesByCompanyId(ctx.tenant.companyId);
    const chunks = await knowledgeDb.getKnowledgeChunksByCompanyId(ctx.tenant.companyId);
    const { knowledgeBaseToMarkdown } = await import("../shared/knowledge-export");
    const companyName = company?.name ?? "Empresa";
    return {
      companyName,
      markdown: knowledgeBaseToMarkdown(companyName, sources, chunks),
    };
  }),

  /**
   * List knowledge sources for company
   */
  listSources: tenantProcedure
    .input(
      z.object({
        teamId: z.number().optional(),
      }).optional()
    )
    .query(async ({ ctx, input }) => {
      let sources;
      if (input?.teamId) {
        sources = await knowledgeDb.getKnowledgeSourcesByTeamId(input.teamId);
      } else {
        sources = await knowledgeDb.getKnowledgeSourcesByCompanyId(ctx.tenant.companyId);
      }
      
      // Only sources of the active company
      sources = sources.filter((source) => source.companyId === ctx.tenant.companyId);

      const chunkCounts = await knowledgeDb.countChunksBySourceForCompany(ctx.tenant.companyId);

      // Enrich with chunk and embedding counts
      const enriched = await Promise.all(
        sources.map(async (source) => {
          const embeddingsCount = await knowledgeDb.countEmbeddingsBySourceId(source.id);
          return {
            ...sanitizeSourceMetadata(source),
            chunksCount: chunkCounts[source.id] ?? 0,
            embeddingsCount,
          };
        })
      );
      
      return enriched;
    }),

  /**
   * Get knowledge source details
   */
  getSource: tenantProcedure
    .input(z.object({ sourceId: z.number() }))
    .query(async ({ ctx, input }) => {
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);
      
      if (!source || source.companyId !== ctx.tenant.companyId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Fonte de conhecimento não encontrada",
        });
      }
      
      // Get chunks for this source
      const chunks = await knowledgeDb.getKnowledgeChunksBySourceId(input.sourceId);
      
      return { ...sanitizeSourceMetadata(source), chunksCount: chunks.length };
    }),

  /**
   * Read only: chunks of a source in order, paginated, with optional text search
   */
  getSourceChunks: tenantProcedure
    .input(
      z.object({
        sourceId: z.number(),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(200).default(50),
        search: z.string().max(200).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);

      if (!source || source.companyId !== ctx.tenant.companyId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Fonte de conhecimento não encontrada",
        });
      }

      const { items, total } = await knowledgeDb.getKnowledgeChunksPage({
        sourceId: input.sourceId,
        companyId: ctx.tenant.companyId,
        offset: input.offset,
        limit: input.limit,
        search: input.search,
      });

      return {
        source: {
          id: source.id,
          name: source.name,
          type: source.type,
          status: source.status,
          createdAt: source.createdAt,
          sourceUrl:
            source.type === "miro_board" || (source.metadata as any)?.kind === "git" ? source.sourceUrl : null,
        },
        items,
        total,
        offset: input.offset,
        limit: input.limit,
        hasMore: input.offset + items.length < total,
      };
    }),

  /**
   * Delete knowledge source and all its chunks/embeddings
   */
  deleteSource: tenantProcedure
    .input(z.object({ sourceId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);
      
      if (!source || source.companyId !== ctx.tenant.companyId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Fonte de conhecimento não encontrada",
        });
      }
      
      // Delete embeddings and chunks (cascade should handle this, but being explicit)
      await knowledgeDb.deleteKnowledgeEmbeddingsBySourceId(input.sourceId);
      await knowledgeDb.deleteKnowledgeChunksBySourceId(input.sourceId);
      
      // Delete source
      await knowledgeDb.deleteKnowledgeSource(input.sourceId);
      
      return { success: true };
    }),

  /**
   * Re-index a knowledge source
   */
  reindexSource: tenantProcedure
    .input(z.object({ sourceId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);
      
      if (!source || source.companyId !== ctx.tenant.companyId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Fonte de conhecimento não encontrada",
        });
      }
      
      // Delete existing chunks and embeddings
      await knowledgeDb.deleteKnowledgeEmbeddingsBySourceId(input.sourceId);
      await knowledgeDb.deleteKnowledgeChunksBySourceId(input.sourceId);
      
      // Reset source status
      await knowledgeDb.updateKnowledgeSource(input.sourceId, {
        status: 'pending',
        processedChunks: 0,
        totalChunks: 0,
        errorMessage: null,
      });
      
      // Start processing again
      processKnowledgeSource(input.sourceId).catch((error) => {
        console.error(`[Knowledge] Failed to reindex source ${input.sourceId}:`, error);
      });
      
      return { success: true, message: "Re-indexação iniciada" };
    }),

  /**
   * Conecta um repositório git (GitHub ou outro com https) como fonte de código.
   * O token é opcional, fica criptografado no servidor e nunca volta para o cliente.
   */
  connectGitRepo: tenantProcedure
    .input(
      z.object({
        repoUrl: gitRepoUrlSchema,
        branch: z.string().trim().max(200).optional(),
        name: z.string().trim().max(200).optional(),
        token: z.string().trim().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      const gh = parseGithubRepo(input.repoUrl);
      const repoUrl = gh ? `https://github.com/${gh.owner}/${gh.repo}` : input.repoUrl.replace(/\/+$/, "");
      const name = input.name || (gh ? `${gh.owner}/${gh.repo}` : repoUrl.split("/").slice(-2).join("/"));

      const sourceId = await knowledgeDb.createKnowledgeSource({
        companyId: ctx.tenant.companyId,
        teamId: null,
        name,
        type: "code_repo",
        status: "pending",
        sourceUrl: repoUrl,
        createdBy: ctx.user.id,
        metadata: {
          kind: "git",
          repoUrl,
          branch: input.branch || null,
          tokenEnc: input.token ? encryptSecret(input.token) : null,
          connectedAt: new Date().toISOString(),
        },
      });

      processKnowledgeSource(sourceId).catch((error) => {
        console.error(`[Knowledge] Failed to index git repo for source ${sourceId}:`, error instanceof Error ? error.message : error);
      });

      return { sourceId, message: "Indexação do repositório iniciada" };
    }),

  /**
   * Atualiza branch e/ou token de um repositório git conectado e reindexa.
   * token: string nova substitui, string vazia remove, ausente mantém.
   */
  updateGitRepo: tenantProcedure
    .input(
      z.object({
        sourceId: z.number(),
        name: z.string().trim().min(1).max(200).optional(),
        repoUrl: gitRepoUrlSchema.optional(),
        branch: z.string().trim().max(200).optional(),
        token: z.string().trim().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);
      const meta = (source?.metadata ?? {}) as Record<string, any>;
      if (!source || source.companyId !== ctx.tenant.companyId || meta.kind !== "git") {
        throw new TRPCError({ code: "NOT_FOUND", message: "Repositório não encontrado" });
      }
      const next: Record<string, any> = { ...meta };
      let sourceUrl = source.sourceUrl;
      if (input.repoUrl !== undefined) {
        const gh = parseGithubRepo(input.repoUrl);
        sourceUrl = gh ? `https://github.com/${gh.owner}/${gh.repo}` : input.repoUrl.replace(/\/+$/, "");
        next.repoUrl = sourceUrl;
      }
      if (input.branch !== undefined) next.branch = input.branch || null;
      if (input.token !== undefined) next.tokenEnc = input.token ? encryptSecret(input.token) : null;

      await knowledgeDb.deleteKnowledgeEmbeddingsBySourceId(input.sourceId);
      await knowledgeDb.deleteKnowledgeChunksBySourceId(input.sourceId);
      await knowledgeDb.updateKnowledgeSource(input.sourceId, {
        ...(input.name ? { name: input.name } : {}),
        sourceUrl,
        metadata: next,
        status: "pending",
        processedChunks: 0,
        totalChunks: 0,
        errorMessage: null,
      });
      processKnowledgeSource(input.sourceId).catch((error) => {
        console.error(`[Knowledge] Failed to reindex git repo ${input.sourceId}:`, error instanceof Error ? error.message : error);
      });
      return { success: true };
    }),

  /**
   * Import Miro board via URL
   */
  importMiroBoard: tenantProcedure
    .input(
      z.object({
        boardUrl: z.string().url("URL inválida"),
        name: z.string().optional(),
        teamId: z.number().optional(),
        token: z.string().trim().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      const { extractBoardId } = await import("./_core/miro-ingestion");
      
      // Validate Miro URL
      const boardId = extractBoardId(input.boardUrl);
      if (!boardId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "URL do Miro inválida. Use o formato: https://miro.com/app/board/<id>/",
        });
      }

      // Create source
      const sourceName = input.name || `Miro Board ${boardId}`;
      const sourceId = await knowledgeDb.createKnowledgeSource({
        companyId: ctx.tenant.companyId,
        teamId: input.teamId || null,
        name: sourceName,
        type: 'miro_board',
        status: 'pending',
        sourceUrl: input.boardUrl,
        metadata: {
          kind: "miro",
          boardId,
          tokenEnc: input.token ? encryptSecret(input.token) : null,
          connectedAt: new Date().toISOString(),
        },
        createdBy: ctx.user.id,
      });

      // Start processing
      processKnowledgeSource(sourceId).catch((error) => {
        console.error(`[Knowledge] Failed to process Miro board ${sourceId}:`, error);
      });

      return { sourceId, boardId, message: "Importação do Miro iniciada" };
    }),

  /**
   * Atualiza nome, URL e/ou token de um board do Miro conectado e reimporta.
   * token: string nova substitui, string vazia remove, ausente mantém.
   */
  updateMiroBoard: tenantProcedure
    .input(
      z.object({
        sourceId: z.number(),
        name: z.string().trim().min(1).max(200).optional(),
        boardUrl: z.string().trim().url("URL inválida").optional(),
        token: z.string().trim().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertCanManageKnowledge(ctx);
      const source = await knowledgeDb.getKnowledgeSourceById(input.sourceId);
      if (!source || source.companyId !== ctx.tenant.companyId || source.type !== "miro_board") {
        throw new TRPCError({ code: "NOT_FOUND", message: "Board do Miro não encontrado" });
      }
      const next: Record<string, any> = { ...((source.metadata ?? {}) as Record<string, any>), kind: "miro" };
      let sourceUrl = source.sourceUrl;
      if (input.boardUrl !== undefined) {
        const { extractBoardId } = await import("./_core/miro-ingestion");
        const boardId = extractBoardId(input.boardUrl);
        if (!boardId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "URL do Miro inválida. Use o formato: https://miro.com/app/board/<id>/",
          });
        }
        sourceUrl = input.boardUrl;
        next.boardId = boardId;
      }
      if (input.token !== undefined) next.tokenEnc = input.token ? encryptSecret(input.token) : null;

      await knowledgeDb.deleteKnowledgeEmbeddingsBySourceId(input.sourceId);
      await knowledgeDb.deleteKnowledgeChunksBySourceId(input.sourceId);
      await knowledgeDb.updateKnowledgeSource(input.sourceId, {
        ...(input.name ? { name: input.name } : {}),
        sourceUrl,
        metadata: next,
        status: "pending",
        processedChunks: 0,
        totalChunks: 0,
        errorMessage: null,
      });
      processKnowledgeSource(input.sourceId).catch((error) => {
        console.error(`[Knowledge] Failed to reimport Miro board ${input.sourceId}:`, error instanceof Error ? error.message : error);
      });
      return { success: true };
    }),
});
