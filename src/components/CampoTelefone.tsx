"use client";

import { analisarTelefone, bandeiraPais, ERRO_TELEFONE_INVALIDO } from "@/lib/whatsapp/telefone";

// Campo de telefone do cadastro (§10.21): aceita qualquer formato ("+1 407
// 308-1482", "(11) 99999-9999"), mostra o país detectado e avisa quando o
// número é inválido. A validação que vale é a do servidor
// (validarTelefoneCadastro); esta só antecipa a mensagem.

export function estadoTelefone(valor: string): { pais: string | null; invalido: boolean } {
  if (!valor.trim()) return { pais: null, invalido: false };
  const a = analisarTelefone(valor);
  return a?.valido ? { pais: a.pais, invalido: false } : { pais: null, invalido: true };
}

export default function CampoTelefone({
  label,
  name,
  value,
  onChange,
  className = "",
}: {
  label: string;
  name: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  className?: string;
}) {
  const { pais, invalido } = estadoTelefone(value);
  return (
    <div className={className}>
      <label className="mb-1 block text-sm font-medium text-fg" htmlFor={`campo-${name}`}>
        {label}
      </label>
      <div className="relative">
        <input
          id={`campo-${name}`}
          type="tel"
          name={name}
          value={value}
          onChange={onChange}
          placeholder="(11) 99999-9999 ou +1 407 308-1482"
          aria-invalid={invalido}
          aria-describedby={invalido ? `erro-${name}` : undefined}
          className={`w-full rounded-lg border bg-bg px-3 py-2 pr-16 text-fg outline-none focus:ring-2 ${
            invalido ? "border-red-500 focus:border-red-500 focus:ring-red-500/20" : "border-border focus:border-gold focus:ring-gold/20"
          }`}
        />
        {pais && (
          <span
            className="pointer-events-none absolute inset-y-0 right-3 flex items-center gap-1 text-xs font-medium text-muted"
            title={`País detectado: ${pais}`}
          >
            <span aria-hidden>{bandeiraPais(pais)}</span>
            {pais}
          </span>
        )}
      </div>
      {invalido && (
        <p id={`erro-${name}`} className="mt-1 text-xs text-red-500">
          {ERRO_TELEFONE_INVALIDO}
        </p>
      )}
    </div>
  );
}
