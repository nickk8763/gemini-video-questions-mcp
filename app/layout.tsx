import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Gemini Video Questions MCP",
  description: "Servidor MCP privado para análise de vídeos com Gemini."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="pt-BR"><body>{children}</body></html>;
}