import { NextResponse } from "next/server";
import { getUsuarioLogado } from "@/lib/auth";
import { pode } from "@/lib/permissoes";
import { montarFunil } from "@/lib/funil";
import { carregarDadosFunil } from "@/lib/funilDados";

// GET /api/funil — as duas faixas do Funil (ARCHITECTURE.md §16), calculadas
// na hora a partir dos dados (nada de etapa automática gravada). Leads exige
// atenderWhatsapp; Pacientes exige operarAgenda. A faixa sem permissão volta
// null com a mensagem em erroLeads / erroPacientes.
export async function GET() {
  const usuario = await getUsuarioLogado();
  if (!usuario) return NextResponse.json({ erro: "não autenticado" }, { status: 401 });

  const veLeads = pode(usuario.papel, "atenderWhatsapp");
  const vePacientes = pode(usuario.papel, "operarAgenda");
  if (!veLeads && !vePacientes) {
    return NextResponse.json({ erro: "Seu perfil não tem acesso ao Funil." }, { status: 403 });
  }

  const dados = await carregarDadosFunil(usuario.clinicaId);
  const funil = montarFunil({ ...dados, agora: new Date() });

  return NextResponse.json({
    leads: veLeads ? funil.leads : null,
    pacientes: vePacientes ? funil.pacientes : null,
    erroLeads: veLeads ? null : "Seu perfil não tem acesso aos leads (mesma permissão da inbox do WhatsApp).",
    erroPacientes: vePacientes ? null : "Seu perfil não tem acesso aos pacientes da agenda.",
  });
}
