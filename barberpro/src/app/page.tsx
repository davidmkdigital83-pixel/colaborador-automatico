import Link from "next/link";
import PlanSubscribeButton, { PlanFreeButton } from "@/components/PlanSubscribeButton";
import {
  CalendarDays,
  Users,
  Wallet,
  Gift,
  Package,
  Star,
  Scissors,
  ArrowRight,
  Search,
} from "lucide-react";

const features = [
  {
    icon: CalendarDays,
    title: "Agenda online",
    description:
      "Seus clientes agendam sozinhos pelo link da barbearia, sem precisar ligar ou mandar mensagem.",
  },
  {
    icon: Users,
    title: "Gestão de clientes",
    description:
      "Histórico de atendimentos, preferências e contato de cada cliente em um só lugar.",
  },
  {
    icon: Wallet,
    title: "Financeiro simples",
    description:
      "Controle de entradas, saídas e comissões por profissional, com visão do mês em tempo real.",
  },
  {
    icon: Gift,
    title: "Fidelidade",
    description:
      "Programa de pontos automático: o cliente acumula a cada corte e volta para resgatar.",
  },
  {
    icon: Package,
    title: "Pacotes e produtos",
    description:
      "Venda pacotes de serviços e controle o estoque de produtos da barbearia.",
  },
  {
    icon: Star,
    title: "Avaliações",
    description:
      "Receba avaliações dos clientes e mostre a reputação da sua barbearia para novos clientes.",
  },
];

const plans = [
  {
    id: "solo",
    name: "Solo",
    professionals: "1 profissional",
    price: "Grátis",
    description: "Para começar sozinho e testar tudo.",
    highlight: false,
  },
  {
    id: "equipe",
    name: "Equipe",
    professionals: "Até 5 profissionais",
    price: "R$ 49/mês",
    description: "Para barbearias pequenas com equipe.",
    highlight: true,
  },
  {
    id: "pro",
    name: "Pro",
    professionals: "Profissionais ilimitados",
    price: "R$ 99/mês",
    description: "Para barbearias grandes, sem limite de equipe.",
    highlight: false,
  },
];

export default function Home() {
  return (
    <main className="mx-auto max-w-6xl px-4 pb-20">
      {/* Header */}
      <header className="flex items-center justify-between py-6">
        <Link href="/" className="flex items-center gap-2 text-xl font-bold">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#2f9bff]">
            <Scissors className="h-5 w-5 text-white" />
          </span>
          BarberPro
        </Link>
        <Link href="/painel" className="btn-outline !px-4 !py-2 text-sm">
          Acessar painel
        </Link>
      </header>

      {/* Hero */}
      <section className="py-16 text-center sm:py-24">
        <h1 className="mx-auto max-w-3xl text-4xl font-bold leading-tight sm:text-5xl">
          A gestão da sua barbearia,{" "}
          <span className="text-[#2f9bff]">sem complicação</span>
        </h1>
        <p className="mx-auto mt-5 max-w-2xl text-lg text-[#e8e8ef]/70">
          Agenda online, clientes, financeiro e fidelidade em um só lugar.
          Configure em poucos minutos e deixe a barbearia rodar no automático.
        </p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Link href="/onboarding" className="btn-primary">
            Começar grátis
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link href="/buscar" className="btn-outline">
            <Search className="h-4 w-4" />
            Buscar barbearia
          </Link>
        </div>
      </section>

      {/* Funcionalidades */}
      <section className="py-10">
        <h2 className="text-center text-2xl font-bold sm:text-3xl">
          Tudo o que a sua barbearia precisa
        </h2>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f) => (
            <article key={f.title} className="card">
              <f.icon className="h-7 w-7 text-[#2f9bff]" />
              <h3 className="mt-3 text-lg font-semibold">{f.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#e8e8ef]/70">
                {f.description}
              </p>
            </article>
          ))}
        </div>
      </section>

      {/* Preços */}
      <section className="py-14">
        <h2 className="text-center text-2xl font-bold sm:text-3xl">
          Preços por número de profissionais
        </h2>
        <p className="mt-2 text-center text-[#e8e8ef]/70">
          Sem taxa por agendamento. Cancele quando quiser.
        </p>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {plans.map((plan) => (
            <article
              key={plan.name}
              className={`card flex flex-col ${
                plan.highlight ? "!border-[#2f9bff] ring-1 ring-[#2f9bff]" : ""
              }`}
            >
              <h3 className="text-lg font-semibold">{plan.name}</h3>
              <p className="mt-1 text-sm text-[#e8e8ef]/70">
                {plan.professionals}
              </p>
              <p className="mt-4 text-3xl font-bold">{plan.price}</p>
              <p className="mt-2 flex-1 text-sm text-[#e8e8ef]/70">
                {plan.description}
              </p>
              {plan.id === "solo" ? (
                <PlanFreeButton highlight={plan.highlight} />
              ) : (
                <PlanSubscribeButton
                  planId={plan.id}
                  planName={plan.name}
                  highlight={plan.highlight}
                />
              )}
            </article>
          ))}
        </div>
      </section>

      {/* CTA final */}
      <section className="card py-12 text-center">
        <h2 className="text-2xl font-bold">
          Pronto para organizar a sua barbearia?
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-[#e8e8ef]/70">
          Cadastre localização, serviços e profissionais em 4 passos e comece a
          receber agendamentos hoje.
        </p>
        <Link href="/onboarding" className="btn-green mt-6">
          Começar grátis
          <ArrowRight className="h-4 w-4" />
        </Link>
      </section>
    </main>
  );
}
