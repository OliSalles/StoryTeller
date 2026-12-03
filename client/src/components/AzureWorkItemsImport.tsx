import { useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Cloud, Info } from "lucide-react";
import { trpc } from "../lib/trpc";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

/** Importa work items de um projeto do Azure DevOps da empresa para a base de conhecimento */
export function AzureWorkItemsImport({ companyId }: { companyId?: number }) {
  const utils = trpc.useUtils();
  const { data: config, isLoading } = trpc.azureDevOpsImproved.getFullConfig.useQuery();
  const projects = config?.projects ?? [];
  const hasConnection = Boolean(config?.credentials?.hasPat && config?.credentials?.organization);

  const [projectId, setProjectId] = useState<string>("");
  const [areaPath, setAreaPath] = useState("");
  const [iterationPath, setIterationPath] = useState("");

  useEffect(() => {
    if (!projectId && projects.length > 0) setProjectId(String(projects[0].id));
  }, [projects, projectId]);

  const importItems = trpc.knowledge.importAzureWorkItems.useMutation({
    onSuccess: () => {
      toast.success("Importação do Azure DevOps iniciada! Acompanhe na aba Fontes.");
      setAreaPath("");
      setIterationPath("");
      utils.knowledge.listSources.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const companyLink = companyId ? `/company/${companyId}` : "/company/settings";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Cloud className="h-4 w-4" /> Importar do Azure DevOps
        </CardTitle>
        <CardDescription>
          Traz as User Stories, Features, Épicos e Bugs de um projeto para a base. Assim a geração de features e o chat
          conhecem o que já está planejado ou entregue.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Carregando conexão...</p>
        ) : !hasConnection || projects.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {hasConnection ? "Cadastre um projeto" : "Configure a conexão (organização e token)"} do Azure DevOps no{" "}
            <Link href={companyLink} className="font-medium text-primary hover:underline">
              detalhe da empresa
            </Link>{" "}
            para poder importar.
          </p>
        ) : (
          <>
            <div className="space-y-2">
              <Label>Projeto</Label>
              <Select value={projectId} onValueChange={setProjectId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Escolha o projeto" />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((p: { id: number; name: string }) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="azure-area">Área (opcional)</Label>
                <Input
                  id="azure-area"
                  placeholder="Projeto\Time"
                  value={areaPath}
                  onChange={(e) => setAreaPath(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="azure-iteration">Iteração (opcional)</Label>
                <Input
                  id="azure-iteration"
                  placeholder="Projeto\Sprint 10"
                  value={iterationPath}
                  onChange={(e) => setIterationPath(e.target.value)}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Use o caminho completo como aparece no Azure, por exemplo <code>MeuProjeto\Pagamentos</code>. Itens dentro
              do caminho também entram. Tasks e casos de teste ficam de fora. Até os 1.000 itens alterados mais
              recentemente.
            </p>
            <div className="flex items-start gap-2 rounded-md border p-3 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <p>
                A base guarda uma cópia do momento da importação. Para trazer as mudanças feitas no Azure, use
                "Reindexar" na fonte.
              </p>
            </div>
            <Button
              className="w-full"
              disabled={!projectId || importItems.isPending}
              onClick={() =>
                importItems.mutate({
                  projectId: Number(projectId),
                  areaPath: areaPath.trim() || undefined,
                  iterationPath: iterationPath.trim() || undefined,
                })
              }
            >
              <Cloud className="mr-2 h-4 w-4" />
              {importItems.isPending ? "Iniciando..." : "Importar work items"}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
