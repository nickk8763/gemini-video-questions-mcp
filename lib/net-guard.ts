import dns from "node:dns";
import { BlockList, isIP } from "node:net";
import { UserFacingError } from "./errors";

/** Faixas que nunca devem ser alcançadas pelo servidor (SSRF). */
const blocked = new BlockList();
const V4: Array<[string, number]> = [
  ["0.0.0.0", 8], // "esta rede"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local + metadados de nuvem (169.254.169.254)
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4] // reservado + broadcast
];
const V6: Array<[string, number]> = [
  ["::", 96], // ::, ::1 e IPv4-compatível
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48],
  ["100::", 64], // descarte
  ["2001::", 23], // protocolo IETF (inclui Teredo)
  ["2001:db8::", 32], // documentação
  ["2002::", 16], // 6to4
  ["fc00::", 7], // ULA
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (obsoleto)
  ["ff00::", 8] // multicast
];
for (const [net, prefix] of V4) blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of V6) blocked.addSubnet(net, prefix, "ipv6");

/** Converte `::ffff:a.b.c.d` / `::ffff:7f00:1` para o IPv4 embutido, se houver. */
function embeddedIpv4(ip: string): string | null {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (dotted) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

/** true somente para endereços IP públicos e roteáveis. */
export function isPublicIp(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").split("%")[0];
  const family = isIP(ip);
  if (family === 0) return false;
  if (family === 4) return !blocked.check(ip, "ipv4");
  const mapped = embeddedIpv4(ip);
  if (mapped) return isPublicIp(mapped);
  return !blocked.check(ip, "ipv6");
}

const FORBIDDEN_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".lan"];

/**
 * Validação sintática da URL (antes de qualquer conexão).
 * A defesa principal contra DNS rebinding está em `guardedLookup`, executado no momento da conexão.
 */
export function validateMediaUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UserFacingError("URL inválida.");
  }
  if (url.protocol !== "https:") throw new UserFacingError("O link do arquivo precisa usar HTTPS.");
  if (url.username || url.password) {
    throw new UserFacingError("Links com usuário/senha embutidos não são aceitos.");
  }
  if (url.port && url.port !== "443") {
    throw new UserFacingError("Somente a porta HTTPS padrão (443) é permitida.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) {
    // O parser de URL já normaliza formas decimais/hex/octais (ex.: http://2130706433) para a forma pontuada.
    if (!isPublicIp(bare)) throw new UserFacingError("Endereço não permitido.");
    return url;
  }
  if (
    !host.includes(".") ||
    host === "localhost" ||
    FORBIDDEN_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new UserFacingError("Endereço não permitido.");
  }
  return url;
}

export type LookupAddress = { address: string; family: number };
export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

const systemResolver: Resolver = async (hostname) =>
  dns.promises.lookup(hostname, { all: true, verbatim: true });

/**
 * Função `lookup` para o socket TLS: resolve o DNS e só devolve endereços públicos.
 * Como é chamada pelo próprio socket no momento da conexão, não há janela entre
 * "verificar" e "conectar" (protege contra DNS rebinding) e vale para cada redirecionamento.
 */
export function createGuardedLookup(resolve: Resolver = systemResolver) {
  return (
    hostname: string,
    options: { all?: boolean } | number | undefined,
    callback: (err: Error | null, address?: string | LookupAddress[], family?: number) => void
  ) => {
    const wantsAll = typeof options === "object" && options?.all === true;
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((a) => !isPublicIp(a.address))) {
          callback(new UserFacingError("Endereço não permitido."));
          return;
        }
        if (wantsAll) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
      () => callback(new UserFacingError("Não foi possível resolver o endereço do arquivo."))
    );
  };
}

export const guardedLookup = createGuardedLookup();
