import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BarberPro — Gestão para Barbearias",
  description:
    "Agenda online, gestão de clientes, financeiro e fidelidade para a sua barbearia. Simples, rápido e feito para barbeiros.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <body className="min-h-screen bg-[#0f0f14] text-[#e8e8ef] antialiased">
        {children}
      </body>
    </html>
  );
}
