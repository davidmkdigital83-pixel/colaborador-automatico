"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  MapPin,
  Scissors,
  Users,
  Trash2,
  Plus,
  Check,
  ArrowLeft,
  ArrowRight,
  Tag,
} from "lucide-react";
import { getSupabaseBrowser, isDemoMode, signUp } from "@/lib/auth";
import { saveDemoCollection } from "@/lib/data";
import { DEFAULT_SETTINGS } from "@/lib/settings";

const STORAGE_KEY = "barber-onboarding";

const STEPS = [
  { id: 1, label: "Localização", icon: MapPin },
  { id: 2, label: "Segmentação", icon: Tag },
  { id: 3, label: "Serviços", icon: Scissors },
  { id: 4, label: "Profissionais", icon: Users },
];

const DURATIONS = ["15", "30", "45", "60", "90", "120"];

const SEGMENTS = [
  "Corte masculino",
  "Barba",
  "Corte + Barba",
  "Sobrancelha",
  "Pigmentação",
  "Alisamento / Relaxamento",
  "Coloração",
  "Atendimento infantil",
  "Atendimento domiciliar",
];

type Service = {
  id: string;
  description: string;
  price: string;
  duration: string;
};

type Professional = {
  id: string;
  name: string;
  specialty: string;
};

type OnboardingState = {
  step: number;
  location: {
    name: string;
    phone: string;
    cep: string;
    address: string;
    city: string;
    state: string;
  };
  segments: string[];
  services: Service[];
  professionals: Professional[];
};

const EMPTY_STATE: OnboardingState = {
  step: 1,
  location: { name: "", phone: "", cep: "", address: "", city: "", state: "" },
  segments: [],
  services: [],
  professionals: [],
};

function loadState(): OnboardingState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_STATE;
    return { ...EMPTY_STATE, ...JSON.parse(raw) };
  } catch {
    return EMPTY_STATE;
  }
}

export default function OnboardingPage() {
  const router = useRouter();
  const [state, setState] = useState<OnboardingState>(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);

  // Serviço em edição (passo 3)
  const [serviceDesc, setServiceDesc] = useState("");
  const [servicePrice, setServicePrice] = useState("");
  const [serviceDuration, setServiceDuration] = useState("30");

  // Profissional em edição (passo 4)
  const [proName, setProName] = useState("");
  const [proSpecialty, setProSpecialty] = useState("");

  // Conta do dono (criada no Supabase Auth ao concluir, quando houver
  // Supabase configurado; no modo demo o fluxo antigo é mantido).
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerPassword, setOwnerPassword] = useState("");
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState("");
  const [finishInfo, setFinishInfo] = useState("");
  // Dono que já entrou (ex.: veio do painel sem barbearia vinculada).
  const [sessionEmail, setSessionEmail] = useState<string | null>(null);

  useEffect(() => {
    getSupabaseBrowser()
      ?.auth.getSession()
      .then(({ data }) => setSessionEmail(data.session?.user.email ?? null));
  }, []);

  useEffect(() => {
    setState(loadState());
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (loaded) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  }, [state, loaded]);

  const step = state.step;

  function setLocation<K extends keyof OnboardingState["location"]>(
    key: K,
    value: string,
  ) {
    setState((s) => ({ ...s, location: { ...s.location, [key]: value } }));
  }

  function toggleSegment(segment: string) {
    setState((s) => ({
      ...s,
      segments: s.segments.includes(segment)
        ? s.segments.filter((x) => x !== segment)
        : [...s.segments, segment],
    }));
  }

  function addService() {
    if (!serviceDesc.trim()) return;
    const service: Service = {
      id: crypto.randomUUID(),
      description: serviceDesc.trim(),
      price: servicePrice.trim(),
      duration: serviceDuration,
    };
    setState((s) => ({ ...s, services: [...s.services, service] }));
    setServiceDesc("");
    setServicePrice("");
    setServiceDuration("30");
  }

  function removeService(id: string) {
    setState((s) => ({
      ...s,
      services: s.services.filter((x) => x.id !== id),
    }));
  }

  function addProfessional() {
    if (!proName.trim()) return;
    const pro: Professional = {
      id: crypto.randomUUID(),
      name: proName.trim(),
      specialty: proSpecialty.trim(),
    };
    setState((s) => ({ ...s, professionals: [...s.professionals, pro] }));
    setProName("");
    setProSpecialty("");
  }

  function removeProfessional(id: string) {
    setState((s) => ({
      ...s,
      professionals: s.professionals.filter((x) => x.id !== id),
    }));
  }

  function goBack() {
    setState((s) => ({ ...s, step: Math.max(1, s.step - 1) }));
  }

  function goNext() {
    setState((s) => ({ ...s, step: Math.min(4, s.step + 1) }));
  }

  async function finish() {
    setFinishError("");
    setFinishInfo("");

    // Modo demo (ou sem Supabase): grava no armazenamento local do painel.
    if (isDemoMode()) {
      saveDemoOnboarding(state);
      localStorage.removeItem(STORAGE_KEY);
      router.push("/painel");
      return;
    }

    if (!state.location.name.trim()) {
      setFinishError("Informe o nome da barbearia (passo 1) antes de concluir.");
      return;
    }
    if (!sessionEmail && (!ownerEmail.trim() || ownerPassword.length < 6)) {
      setFinishError("Informe o e-mail do dono e uma senha com no mínimo 6 caracteres.");
      return;
    }

    setFinishing(true);
    try {
      // 1) Cria a conta Auth do dono (role 'owner' no user_metadata),
      //    a menos que ele já esteja logado.
      const supabase = getSupabaseBrowser();
      let userId: string | undefined;
      let needsEmailConfirmation = false;
      if (sessionEmail) {
        const { data } = (await supabase?.auth.getUser()) ?? {};
        userId = data?.user?.id;
      } else {
        const signup = await signUp({
          email: ownerEmail,
          password: ownerPassword,
          role: "owner",
          fullName: state.location.name.trim(),
          phone: state.location.phone,
        });
        if (!signup.ok || !signup.userId) {
          setFinishError(signup.error ?? "Não foi possível criar a conta.");
          return;
        }
        userId = signup.userId;
        needsEmailConfirmation = Boolean(signup.needsEmailConfirmation);
      }
      if (!userId) {
        setFinishError("Sessão expirada. Entre de novo e conclua o cadastro.");
        return;
      }

      // 2) Cria o establishment + serviços + profissionais no Supabase e
      //    grava o claim `app_metadata.establishment_id` (rota server-only,
      //    com service_role key — ver src/app/api/onboarding/route.ts).
      const { data: sessionData } = (await supabase?.auth.getSession()) ?? {};
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          accessToken: sessionData?.session?.access_token,
          establishment: {
            name: state.location.name,
            phone: state.location.phone,
            cep: state.location.cep,
            address: state.location.address,
            city: state.location.city,
            state: state.location.state,
            segments: state.segments,
          },
          services: state.services,
          professionals: state.professionals,
        }),
      });
      const payload = (await res.json()) as { error?: string; establishmentId?: string };
      if (!res.ok) {
        setFinishError(payload.error ?? "Não foi possível criar a barbearia.");
        return;
      }

      // 3) O claim só entra no JWT no próximo token: força o refresh para
      //    a sessão já carregar o establishment_id.
      await supabase?.auth.refreshSession();

      localStorage.removeItem(STORAGE_KEY);
      if (needsEmailConfirmation) {
        // Conta criada, mas o e-mail ainda precisa ser confirmado: o
        // middleware barra o /painel sem sessão, então vai para o login
        // com o aviso.
        router.push("/login?message=conta_criada");
        return;
      }
      setFinishInfo("Barbearia criada! Levando você ao painel…");
      router.push("/painel");
      router.refresh();
    } catch {
      setFinishError("Erro de rede ao concluir o cadastro. Tente novamente.");
    } finally {
      setFinishing(false);
    }
  }

  function formatPrice(value: string) {
    if (!value) return "—";
    const n = Number(value.replace(",", "."));
    if (Number.isNaN(n)) return value;
    return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  }

  if (!loaded) return null;

  return (
    <div className="flex min-h-screen">
      {/* Sidebar esquerda */}
      <aside className="hidden w-72 shrink-0 border-r border-[#2a2a38] bg-[#1c1c26] p-6 sm:block">
        <div className="flex items-center gap-2 text-xl font-bold">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#2f9bff]">
            <Scissors className="h-5 w-5 text-white" />
          </span>
          BarberPro
        </div>
        <p className="mt-2 text-sm text-[#e8e8ef]/60">
          Cadastre sua barbearia em 4 passos e comece a receber agendamentos.
        </p>

        <ol className="mt-10 space-y-1">
          {STEPS.map((s) => {
            const done = s.id < step;
            const active = s.id === step;
            return (
              <li
                key={s.id}
                className={`flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-medium ${
                  active
                    ? "bg-[#2f9bff]/15 text-[#2f9bff]"
                    : done
                      ? "text-[#34d399]"
                      : "text-[#e8e8ef]/50"
                }`}
              >
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${
                    active
                      ? "border-[#2f9bff] bg-[#2f9bff] text-white"
                      : done
                        ? "border-[#34d399] bg-[#34d399] text-[#0f0f14]"
                        : "border-[#2a2a38] text-[#e8e8ef]/50"
                  }`}
                >
                  {done ? <Check className="h-4 w-4" /> : <s.icon className="h-4 w-4" />}
                </span>
                <span>
                  <span className="block text-xs opacity-70">Passo {s.id}</span>
                  {s.label}
                </span>
              </li>
            );
          })}
        </ol>
      </aside>

      {/* Conteúdo */}
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10">
        {/* Indicador de passo no mobile */}
        <p className="mb-6 text-sm text-[#e8e8ef]/60 sm:hidden">
          Passo {step} de 4 — {STEPS[step - 1].label}
        </p>

        {/* Passo 1 — Localização */}
        {step === 1 && (
          <section>
            <h1 className="text-2xl font-bold">Localização</h1>
            <p className="mt-1 text-[#e8e8ef]/70">
              Onde fica a sua barbearia? Os clientes vão encontrar você por aqui.
            </p>
            <div className="card mt-6 space-y-4">
              <div>
                <label className="label" htmlFor="loc-name">
                  Nome da barbearia *
                </label>
                <input
                  id="loc-name"
                  className="input"
                  placeholder="Ex.: Barbearia do Zé"
                  value={state.location.name}
                  onChange={(e) => setLocation("name", e.target.value)}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="loc-phone">
                    Telefone / WhatsApp
                  </label>
                  <input
                    id="loc-phone"
                    className="input"
                    placeholder="(00) 00000-0000"
                    value={state.location.phone}
                    onChange={(e) => setLocation("phone", e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="loc-cep">
                    CEP
                  </label>
                  <input
                    id="loc-cep"
                    className="input"
                    placeholder="00000-000"
                    value={state.location.cep}
                    onChange={(e) => setLocation("cep", e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="label" htmlFor="loc-address">
                  Endereço
                </label>
                <input
                  id="loc-address"
                  className="input"
                  placeholder="Rua, número, bairro"
                  value={state.location.address}
                  onChange={(e) => setLocation("address", e.target.value)}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="loc-city">
                    Cidade
                  </label>
                  <input
                    id="loc-city"
                    className="input"
                    placeholder="Ex.: Irecê"
                    value={state.location.city}
                    onChange={(e) => setLocation("city", e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="loc-state">
                    Estado
                  </label>
                  <input
                    id="loc-state"
                    className="input"
                    placeholder="Ex.: BA"
                    value={state.location.state}
                    onChange={(e) => setLocation("state", e.target.value)}
                  />
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Passo 2 — Segmentação */}
        {step === 2 && (
          <section>
            <h1 className="text-2xl font-bold">Segmentação</h1>
            <p className="mt-1 text-[#e8e8ef]/70">
              O que a sua barbearia oferece? Isso ajuda os clientes certos a
              encontrarem você.
            </p>
            <div className="card mt-6">
              <div className="flex flex-wrap gap-2">
                {SEGMENTS.map((seg) => {
                  const selected = state.segments.includes(seg);
                  return (
                    <button
                      key={seg}
                      type="button"
                      onClick={() => toggleSegment(seg)}
                      className={`rounded-full border px-4 py-2 text-sm font-medium transition ${
                        selected
                          ? "border-[#2f9bff] bg-[#2f9bff] text-white"
                          : "border-[#2a2a38] text-[#e8e8ef]/70 hover:border-[#2f9bff]"
                      }`}
                    >
                      {seg}
                    </button>
                  );
                })}
              </div>
              <p className="mt-4 text-sm text-[#e8e8ef]/50">
                {state.segments.length === 0
                  ? "Selecione pelo menos um segmento."
                  : `${state.segments.length} segmento(s) selecionado(s).`}
              </p>
            </div>
          </section>
        )}

        {/* Passo 3 — Serviços */}
        {step === 3 && (
          <section>
            <h1 className="text-2xl font-bold">Serviços</h1>
            <p className="mt-1 text-[#e8e8ef]/70">
              Cadastre os serviços que os clientes poderão agendar.
            </p>

            <div className="card mt-6">
              <div className="grid gap-4 sm:grid-cols-[1fr_140px_140px]">
                <div>
                  <label className="label" htmlFor="svc-desc">
                    Descrição *
                  </label>
                  <input
                    id="svc-desc"
                    className="input"
                    placeholder="Ex.: Corte Social"
                    value={serviceDesc}
                    onChange={(e) => setServiceDesc(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") addService();
                    }}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="svc-price">
                    Valor
                  </label>
                  <input
                    id="svc-price"
                    className="input"
                    inputMode="decimal"
                    placeholder="Ex.: 35,00"
                    value={servicePrice}
                    onChange={(e) => setServicePrice(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") addService();
                    }}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="svc-duration">
                    Duração
                  </label>
                  <select
                    id="svc-duration"
                    className="input"
                    value={serviceDuration}
                    onChange={(e) => setServiceDuration(e.target.value)}
                  >
                    {DURATIONS.map((d) => (
                      <option key={d} value={d}>
                        {d} min
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <button
                type="button"
                onClick={addService}
                disabled={!serviceDesc.trim()}
                className="btn-green mt-4"
              >
                <Plus className="h-4 w-4" />
                Adicionar +
              </button>
            </div>

            <div className="card mt-6">
              <h2 className="text-lg font-semibold">Serviços Cadastrados</h2>
              {state.services.length === 0 ? (
                <p className="mt-4 rounded-lg border border-dashed border-[#2a2a38] py-8 text-center text-[#e8e8ef]/50">
                  Nenhum Serviço Cadastrado
                </p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-[#2a2a38] text-[#e8e8ef]/60">
                        <th className="pb-2 pr-4 font-medium">Descrição</th>
                        <th className="pb-2 pr-4 font-medium">Valor</th>
                        <th className="pb-2 pr-4 font-medium">Duração</th>
                        <th className="pb-2 text-right font-medium">Excluir</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.services.map((s) => (
                        <tr
                          key={s.id}
                          className="border-b border-[#2a2a38] last:border-0"
                        >
                          <td className="py-3 pr-4">{s.description}</td>
                          <td className="py-3 pr-4">{formatPrice(s.price)}</td>
                          <td className="py-3 pr-4">{s.duration} min</td>
                          <td className="py-3 text-right">
                            <button
                              type="button"
                              onClick={() => removeService(s.id)}
                              aria-label={`Excluir ${s.description}`}
                              className="inline-flex items-center justify-center rounded-lg p-2 text-[#e8e8ef]/60 transition hover:bg-red-500/10 hover:text-red-400"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Passo 4 — Profissionais */}
        {step === 4 && (
          <section>
            <h1 className="text-2xl font-bold">Profissionais</h1>
            <p className="mt-1 text-[#e8e8ef]/70">
              Quem atende na barbearia? Os clientes escolhem o profissional na
              hora de agendar.
            </p>

            <div className="card mt-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="pro-name">
                    Nome *
                  </label>
                  <input
                    id="pro-name"
                    className="input"
                    placeholder="Ex.: Carlos Silva"
                    value={proName}
                    onChange={(e) => setProName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") addProfessional();
                    }}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="pro-specialty">
                    Especialidade
                  </label>
                  <input
                    id="pro-specialty"
                    className="input"
                    placeholder="Ex.: Cortes e barba"
                    value={proSpecialty}
                    onChange={(e) => setProSpecialty(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") addProfessional();
                    }}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={addProfessional}
                disabled={!proName.trim()}
                className="btn-green mt-4"
              >
                <Plus className="h-4 w-4" />
                Adicionar +
              </button>
            </div>

            <div className="card mt-6">
              <h2 className="text-lg font-semibold">Profissionais Cadastrados</h2>
              {state.professionals.length === 0 ? (
                <p className="mt-4 rounded-lg border border-dashed border-[#2a2a38] py-8 text-center text-[#e8e8ef]/50">
                  Nenhum Profissional Cadastrado
                </p>
              ) : (
                <ul className="mt-4 divide-y divide-[#2a2a38]">
                  {state.professionals.map((p) => (
                    <li key={p.id} className="flex items-center justify-between py-3">
                      <div>
                        <p className="font-medium">{p.name}</p>
                        {p.specialty && (
                          <p className="text-sm text-[#e8e8ef]/60">{p.specialty}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeProfessional(p.id)}
                        aria-label={`Excluir ${p.name}`}
                        className="inline-flex items-center justify-center rounded-lg p-2 text-[#e8e8ef]/60 transition hover:bg-red-500/10 hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Conta do dono — criada no Supabase Auth ao concluir */}
            {sessionEmail ? (
              <div className="card mt-6">
                <h2 className="text-lg font-semibold">Sua conta de acesso</h2>
                <p className="mt-1 text-sm text-[#e8e8ef]/60">
                  Você entrou como <strong>{sessionEmail}</strong>. A barbearia será ligada a esta conta.
                </p>
              </div>
            ) : (
            <div className="card mt-6">
              <h2 className="text-lg font-semibold">Sua conta de acesso</h2>
              <p className="mt-1 text-sm text-[#e8e8ef]/60">
                {isDemoMode()
                  ? "Modo demonstração: nenhuma conta é criada (ative o Supabase para o cadastro real)."
                  : "Com este e-mail e senha você entra no painel da sua barbearia."}
              </p>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="owner-email">
                    E-mail do dono *
                  </label>
                  <input
                    id="owner-email"
                    className="input"
                    type="email"
                    placeholder="voce@email.com"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                  />
                </div>
                <div>
                  <label className="label" htmlFor="owner-password">
                    Senha (mín. 6 caracteres) *
                  </label>
                  <input
                    id="owner-password"
                    className="input"
                    type="password"
                    placeholder="••••••••"
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                  />
                </div>
              </div>
            </div>
            )}
          </section>
        )}

        {/* Navegação */}
        <div className="mt-8 flex items-center justify-between">
          <button
            type="button"
            onClick={goBack}
            disabled={step === 1}
            className="btn-outline disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowLeft className="h-4 w-4" />
            Voltar
          </button>
          {step < 4 ? (
            <button type="button" onClick={goNext} className="btn-primary">
              Continuar
              <ArrowRight className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={finish}
              disabled={finishing}
              className="btn-green disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Check className="h-4 w-4" />
              {finishing ? "Criando sua barbearia…" : "Concluir e ir para o painel"}
            </button>
          )}
        </div>
        {finishError && (
          <p className="mt-4 text-center text-sm text-red-400">{finishError}</p>
        )}
        {finishInfo && (
          <p className="mt-4 text-center text-sm text-[#34d399]">{finishInfo}</p>
        )}
      </main>
    </div>
  );
}

/** Modo demo: a barbearia cadastrada substitui a de exemplo neste navegador. */
function saveDemoOnboarding(state: OnboardingState) {
  const weekDays = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
  const services = state.services.map((s) => ({
    id: s.id,
    name: s.description,
    description: s.description,
    price: Number(String(s.price).replace(",", ".")) || 0,
    durationMin: Number(s.duration) || 30,
    duration: Number(s.duration) || 30,
    category: "",
    color: "#2f9bff",
  }));
  const ids = services.map((s) => s.id);
  const professionals = state.professionals.map((p) => ({
    id: p.id,
    name: p.name,
    phone: "",
    photoInitials: p.name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join(""),
    commissionPct: 40,
    commission: 40,
    serviceIds: ids,
    services: ids,
    permissions: ["agenda"],
    workHours: weekDays.map((day) => ({ day, start: "08:00", end: "19:00" })),
    workDays: weekDays,
    workStart: "08:00",
    workEnd: "19:00",
  }));
  if (!state.location.name.trim()) return;
  saveDemoCollection("services", services);
  saveDemoCollection("professionals", professionals);
  for (const name of ["clients", "appointments", "financial", "reviews", "loyalty", "products", "packages", "stock"]) {
    saveDemoCollection(name, []);
  }
  saveDemoCollection("docs", [
    {
      id: "settings",
      value: {
        ...DEFAULT_SETTINGS,
        info: {
          ...DEFAULT_SETTINGS.info,
          name: state.location.name.trim(),
          phone: state.location.phone,
          address: [state.location.address, state.location.city && `${state.location.city}/${state.location.state}`]
            .filter(Boolean)
            .join(" — "),
        },
      },
    },
  ]);
}
