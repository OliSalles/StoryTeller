import { useState } from "react";
import { Link, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Eye, EyeOff } from "lucide-react";
import { usePageSeo } from "@/hooks/usePageSeo";

// Email e senha do último login com "Lembrar meus dados" ficam neste navegador
// e voltam preenchidos nos dois campos. A lista antiga só tinha o email.
const REMEMBER_KEY = "st_lembrar_dados";
const SAVED_LOGIN_KEY = "st_login_lembrado";
const SAVED_ACCOUNTS_KEY = "st_contas_lembradas";

function readRememberPreference(): boolean {
  try {
    return localStorage.getItem(REMEMBER_KEY) !== "0";
  } catch {
    return true;
  }
}

function readSavedLogin(): { email: string; password: string } | null {
  try {
    const raw = localStorage.getItem(SAVED_LOGIN_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { email?: unknown; password?: unknown };
      if (typeof parsed.email === "string" && parsed.email) {
        return { email: parsed.email, password: typeof parsed.password === "string" ? parsed.password : "" };
      }
    }
    const legacy = JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_KEY) ?? "[]");
    const email = Array.isArray(legacy) ? legacy.find((e): e is string => typeof e === "string") : "";
    return email ? { email, password: "" } : null;
  } catch {
    return null;
  }
}

function writeSavedLogin(login: { email: string; password: string } | null) {
  try {
    if (login) localStorage.setItem(SAVED_LOGIN_KEY, JSON.stringify(login));
    else localStorage.removeItem(SAVED_LOGIN_KEY);
    localStorage.removeItem(SAVED_ACCOUNTS_KEY);
  } catch {
    // ignorar
  }
}

export default function Login() {
  const [, setLocation] = useLocation();
  const remembered = readRememberPreference() ? readSavedLogin() : null;
  const [email, setEmail] = useState(remembered?.email ?? "");
  const [password, setPassword] = useState(remembered?.password ?? "");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState<boolean>(readRememberPreference);
  const [error, setError] = useState("");
  const utils = trpc.useUtils();

  usePageSeo({
    title: "Entrar",
    description: "Acesse sua conta no Story Teller para gerar histórias de usuário com IA.",
    path: "/login",
  });

  const saveCredentials = (loginEmail: string, loginPassword: string) => {
    try {
      localStorage.setItem(REMEMBER_KEY, remember ? "1" : "0");
    } catch {
      // ignorar
    }
    if (remember) {
      writeSavedLogin({ email: loginEmail.trim().toLowerCase(), password: loginPassword });
    } else {
      writeSavedLogin(null);
    }
  };

  const loginMutation = trpc.auth.login.useMutation({
    onSuccess: async (_data, variables) => {
      // Pedir ao navegador para lembrar email e senha (se marcado)
      saveCredentials(variables.email, variables.password);
      // Invalidar cache do usuário
      await utils.auth.me.invalidate();
      // Redirecionar com reload para garantir que o cookie seja lido
      window.location.href = "/generate";
    },
    onError: err => {
      setError(err.message);
    },
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (!email || !password) {
      setError("Preencha todos os campos");
      return;
    }

    loginMutation.mutate({ email, password });
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md shadow-sm border">
        <CardHeader className="space-y-1">
          <div className="flex justify-center mb-4">
            <img src="/logo.png" alt="Story Teller" className="h-40" />
          </div>
          <CardTitle className="text-2xl text-center">
            Bem-vindo ao Story Teller
          </CardTitle>
          <CardDescription className="text-center">
            Entre com sua conta para continuar
          </CardDescription>
        </CardHeader>
        <form onSubmit={handleSubmit} method="post" action="/login" autoComplete="on">
          <CardContent className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                name="email"
                type="email"
                placeholder="seu@email.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
                disabled={loginMutation.isPending}
                autoComplete="username"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">Senha</Label>
                <Link href="/forgot-password" className="text-xs text-primary hover:underline">
                  Esqueci minha senha
                </Link>
              </div>
              <div className="relative">
                <Input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  disabled={loginMutation.isPending}
                  autoComplete="current-password"
                  className="pr-10"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
                  onClick={() => setShowPassword(!showPassword)}
                  disabled={loginMutation.isPending}
                  aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4 text-muted-foreground" />
                  ) : (
                    <Eye className="h-4 w-4 text-muted-foreground" />
                  )}
                </Button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Checkbox
                id="remember"
                checked={remember}
                onCheckedChange={checked => setRemember(checked === true)}
                disabled={loginMutation.isPending}
              />
              <Label htmlFor="remember" className="text-sm font-normal cursor-pointer">
                Lembrar meus dados
              </Label>
            </div>
          </CardContent>

          <CardFooter className="flex flex-col space-y-4 pt-6">
            <Button
              type="submit"
              className="w-full"
              disabled={loginMutation.isPending}
            >
              {loginMutation.isPending ? "Entrando..." : "Entrar"}
            </Button>

            <div className="text-sm text-center text-muted-foreground">
              Não tem uma conta?{" "}
              <Link href="/register" className="text-primary hover:underline">
                Criar conta
              </Link>
            </div>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
