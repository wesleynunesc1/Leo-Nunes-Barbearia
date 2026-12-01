export type ServiceComponent = "corte" | "barba" | "sobrancelha" | "luzes";

export interface ServiceIdentityLike {
  id?: string;
  wixServiceId?: string;
  name?: string;
}

const COMPONENT_BY_WIX_ID: Record<string, ServiceComponent[]> = {
  // Cortes individuais
  "71a2e1ca-2bce-410f-8d98-a64a5225a9ab": ["corte"], // Corte com Leo
  "5fdf0f3a-8e3e-4009-8421-4467ef3b3871": ["corte"], // Corte com Equipe
  // Barba individual
  "2d00c842-d8b6-4f0f-af3d-d14107bea561": ["barba"],
  // Sobrancelha individual
  "ee6ce61d-93fd-402f-8e89-dfe8b0f559d2": ["sobrancelha"],
  // Luzes individual
  "c55a5ddd-4600-412e-9e57-3f5f250a01b7": ["luzes"],
  // Combos
  "f8b38ec2-82fe-41f6-9248-4a4913dbbd02": ["corte", "barba"], // Cabelo + Barba com Leo
  "5b84cd2e-9bcc-4281-97ff-d27bdc6ac309": ["corte", "barba"], // Cabelo + Barba
  "bbb28966-e7c4-4290-8135-3db8d8d1c8b7": ["corte", "sobrancelha"], // Cabelo + Sobrancelha com Leo
  "66165be6-4510-4fe1-8cf2-00436501e0d1": ["corte", "sobrancelha"], // Cabelo + Sobrancelha
  "bc1b2625-68be-49f3-beeb-a5a2108affc7": ["corte", "barba", "sobrancelha"], // Cabelo + Barba + Sobrancelha com Leo
  "27fa2a23-52e3-4897-86ed-3150f047a7a0": ["corte", "barba", "sobrancelha"], // Cabelo + Barba + Sobrancelha
  "4e474f36-266e-48ab-936a-85f78e04189b": ["corte", "luzes"], // Cabelo + Luzes
};

const COMPONENT_LABELS: Record<ServiceComponent, string> = {
  corte: "Corte",
  barba: "Barba",
  sobrancelha: "Sobrancelha",
  luzes: "Luzes",
};

/**
 * Identifica os componentes atômicos inclusos em um serviço ou combo
 * para impedir cobranças duplicadas acidentais (ex.: combo + serviço avulso contido nele).
 */
export function getServiceComponents(service: ServiceIdentityLike): ServiceComponent[] {
  const wixId = (service.wixServiceId || "").trim().toLowerCase();
  if (wixId && COMPONENT_BY_WIX_ID[wixId]) {
    return COMPONENT_BY_WIX_ID[wixId];
  }

  const id = (service.id || "").trim().toLowerCase();
  if (id && COMPONENT_BY_WIX_ID[id]) {
    return COMPONENT_BY_WIX_ID[id];
  }

  const normalizedName = (service.name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const components: ServiceComponent[] = [];
  if (normalizedName.includes("corte") || normalizedName.includes("cabelo")) {
    components.push("corte");
  }
  if (normalizedName.includes("barba")) {
    components.push("barba");
  }
  if (normalizedName.includes("sobrancelha")) {
    components.push("sobrancelha");
  }
  if (normalizedName.includes("luzes")) {
    components.push("luzes");
  }

  return components;
}

export function isSameServiceIdentity(a: ServiceIdentityLike, b: ServiceIdentityLike): boolean {
  if (a.id && b.id && a.id === b.id) return true;
  if (a.wixServiceId && b.wixServiceId && a.wixServiceId === b.wixServiceId) return true;
  if (a.wixServiceId && b.id && a.wixServiceId === b.id) return true;
  if (a.id && b.wixServiceId && a.id === b.wixServiceId) return true;
  return false;
}

/**
 * Verifica se o serviço candidato conflita (sobrepõe componentes) com algum serviço já selecionado.
 * Não considera conflito quando se trata exatamente do mesmo item (toggle de desmarcar).
 */
export function findConflictingSelectedService<
  TCandidate extends ServiceIdentityLike,
  TSelected extends ServiceIdentityLike,
>(
  candidate: TCandidate,
  selected: TSelected[]
): { conflictingService: TSelected; overlappingComponents: ServiceComponent[] } | null {
  const candidateComponents = getServiceComponents(candidate);
  if (candidateComponents.length === 0) return null;

  for (const existing of selected) {
    if (isSameServiceIdentity(candidate, existing)) continue;
    const existingComponents = getServiceComponents(existing);
    const overlapping = candidateComponents.filter((c) => existingComponents.includes(c));
    if (overlapping.length > 0) {
      return {
        conflictingService: existing,
        overlappingComponents: overlapping,
      };
    }
  }

  return null;
}

export function formatServiceConflictMessage(
  candidateName: string,
  conflictingName: string,
  overlappingComponents: ServiceComponent[]
): string {
  const parts = overlappingComponents.map((c) => COMPONENT_LABELS[c]).join(" e ");
  return `"${candidateName}" não pode ser combinado com "${conflictingName}", pois ambos incluem ${parts}. Desmarque "${conflictingName}" se preferir alterar a seleção.`;
}

/**
 * Valida no servidor se um conjunto de serviços contém duplicidade ou sobreposição entre combo e itens individuais.
 */
export function validateServiceSelectionSet<T extends ServiceIdentityLike>(
  services: T[]
): { valid: boolean; message?: string } {
  const seenIds: T[] = [];
  for (const svc of services) {
    if (seenIds.some((prev) => isSameServiceIdentity(prev, svc))) {
      return {
        valid: false,
        message: "Não é permitido selecionar o mesmo serviço mais de uma vez no mesmo agendamento.",
      };
    }

    const conflict = findConflictingSelectedService(svc, seenIds);
    if (conflict) {
      return {
        valid: false,
        message: formatServiceConflictMessage(
          svc.name || "Serviço",
          conflict.conflictingService.name || "Serviço já selecionado",
          conflict.overlappingComponents
        ),
      };
    }

    seenIds.push(svc);
  }

  return { valid: true };
}
