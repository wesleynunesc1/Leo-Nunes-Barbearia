import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BARBERS, getBarberById, getBarberBySlug } from "../../src/data/barbers";
import {
  findConflictingSelectedService,
  validateServiceSelectionSet,
} from "../../src/lib/bookingServiceRules";
import { extractWixServicePricingAndDuration } from "../../src/lib/wixDynamicSync";

describe("catálogo sincronizado dos quatro barbeiros", () => {
  test("mantém ordem oficial e identificadores Wix dos 4 profissionais", () => {
    assert.deepEqual(
      BARBERS.map((b) => b.slug),
      ["leo-nunes", "aleffer-nunes", "helio-victor", "guilherme-oliveira"]
    );
    assert.equal(getBarberBySlug("neymar-aleffer")?.id, "aleffer-nunes");
    assert.equal(getBarberById("neymar-aleffer")?.resourceId, "ea570fb8-8b9c-493d-af1b-437f2b7a9883");
  });

  test("preços da equipe (Neymar, Hélio e Guilherme) estão alinhados com o Wix", () => {
    const teamIds = ["aleffer-nunes", "helio-victor", "guilherme-oliveira"];
    for (const id of teamIds) {
      const barber = getBarberById(id)!;
      assert.ok(barber);

      const byWix = new Map(barber.services.map((s) => [s.wixServiceId, s]));
      assert.equal(byWix.get("5fdf0f3a-8e3e-4009-8421-4467ef3b3871")?.price, 35, `${id} Corte`);
      assert.equal(byWix.get("2d00c842-d8b6-4f0f-af3d-d14107bea561")?.price, 25, `${id} Barba`);
      assert.equal(byWix.get("ee6ce61d-93fd-402f-8e89-dfe8b0f559d2")?.price, 15, `${id} Sobrancelha`);
      assert.equal(byWix.get("5b84cd2e-9bcc-4281-97ff-d27bdc6ac309")?.price, 60, `${id} Cabelo+Barba`);
      assert.equal(byWix.get("27fa2a23-52e3-4897-86ed-3150f047a7a0")?.price, 70, `${id} Cabelo+Barba+Sobrancelha`);
      assert.equal(byWix.get("66165be6-4510-4fe1-8cf2-00436501e0d1")?.price, 50, `${id} Cabelo+Sobrancelha`);
      assert.equal(byWix.get("c0a10935-85ac-4296-8a02-3cb4087c2e87")?.price, 20, `${id} Hidratação`);
      assert.equal(byWix.get("c152abfe-01eb-4af6-b0ef-d61140ef74ef")?.price, 30, `${id} Limpeza Facial`);
      assert.equal(byWix.get("af2c1043-0e8a-4c58-9e8b-f0ea5c41b269")?.price, 10, `${id} Penteado`);
    }
  });

  test("disponibilidade específica por barbeiro preserva regras atuais do Wix", () => {
    const neymar = getBarberById("aleffer-nunes")!;
    const helio = getBarberById("helio-victor")!;
    const guilherme = getBarberById("guilherme-oliveira")!;
    const leo = getBarberById("leo-nunes")!;

    // Luzes indisponíveis para Neymar, disponíveis a R$ 60 para os demais
    assert.equal(neymar.services.some((s) => s.wixServiceId === "c55a5ddd-4600-412e-9e57-3f5f250a01b7"), false);
    assert.equal(helio.services.find((s) => s.wixServiceId === "c55a5ddd-4600-412e-9e57-3f5f250a01b7")?.price, 60);
    assert.equal(guilherme.services.find((s) => s.wixServiceId === "c55a5ddd-4600-412e-9e57-3f5f250a01b7")?.price, 60);
    assert.equal(leo.services.find((s) => s.wixServiceId === "c55a5ddd-4600-412e-9e57-3f5f250a01b7")?.price, 60);

    // Botox indisponível para Guilherme, disponível a R$ 60 para os demais
    assert.equal(guilherme.services.some((s) => s.wixServiceId === "72c69ddf-b07a-4016-ba45-e3559d2c458b"), false);
    assert.equal(neymar.services.find((s) => s.wixServiceId === "72c69ddf-b07a-4016-ba45-e3559d2c458b")?.price, 60);
    assert.equal(helio.services.find((s) => s.wixServiceId === "72c69ddf-b07a-4016-ba45-e3559d2c458b")?.price, 60);
    assert.equal(leo.services.find((s) => s.wixServiceId === "72c69ddf-b07a-4016-ba45-e3559d2c458b")?.price, 60);

    // Especiais do Léo: Corte R$ 40, Cabelo+Barba R$ 65, Cabelo+Barba+Sobrancelha visual R$ 75
    assert.equal(leo.services.find((s) => s.wixServiceId === "71a2e1ca-2bce-410f-8d98-a64a5225a9ab")?.price, 40);
    assert.equal(leo.services.find((s) => s.wixServiceId === "f8b38ec2-82fe-41f6-9248-4a4913dbbd02")?.price, 65);
    assert.equal(leo.services.find((s) => s.wixServiceId === "bc1b2625-68be-49f3-beeb-a5a2108affc7")?.price, 75);
    assert.equal(leo.services.find((s) => s.wixServiceId === "bc1b2625-68be-49f3-beeb-a5a2108affc7")?.formattedPrice, "R$ 75,00");
  });
});

describe("proteção contra seleção simultânea de combo e serviço individual", () => {
  const helio = getBarberById("helio-victor")!;
  const corte = helio.services.find((s) => s.id === "hv-corte")!;
  const barba = helio.services.find((s) => s.id === "hv-barba")!;
  const sobrancelha = helio.services.find((s) => s.id === "hv-sobrancelha")!;
  const cabeloBarba = helio.services.find((s) => s.id === "hv-cabelo-barba")!;
  const comboCompleto = helio.services.find((s) => s.id === "hv-cabelo-barba-sobrancelha")!;
  const hidratacao = helio.services.find((s) => s.id === "hv-hidratacao")!;
  const luzes = helio.services.find((s) => s.id === "hv-luzes")!;
  const cabeloLuzes = helio.services.find((s) => s.id === "hv-cabelo-luzes")!;

  test("bloqueia Cabelo + Barba combinado com Corte ou Barba individuais", () => {
    assert.ok(findConflictingSelectedService(barba, [cabeloBarba]));
    assert.ok(findConflictingSelectedService(corte, [cabeloBarba]));
    assert.ok(findConflictingSelectedService(cabeloBarba, [corte]));
    assert.equal(validateServiceSelectionSet([cabeloBarba, barba]).valid, false);
    assert.equal(validateServiceSelectionSet([cabeloBarba, corte]).valid, false);
  });

  test("bloqueia sobreposição entre dois combos distintos ou Cabelo+Luzes + Luzes", () => {
    assert.equal(validateServiceSelectionSet([cabeloBarba, comboCompleto]).valid, false);
    assert.equal(validateServiceSelectionSet([comboCompleto, sobrancelha]).valid, false);
    assert.equal(validateServiceSelectionSet([cabeloLuzes, luzes]).valid, false);
  });

  test("permite combinações legítimas sem duplicidade e preserva soma correta", () => {
    assert.equal(validateServiceSelectionSet([corte, barba, sobrancelha]).valid, true);
    assert.equal(validateServiceSelectionSet([cabeloBarba, hidratacao]).valid, true);
    assert.equal(validateServiceSelectionSet([comboCompleto, hidratacao]).valid, true);
    assert.equal(validateServiceSelectionSet([cabeloBarba, sobrancelha]).valid, true);
  });

  test("extrai preço e duração do objeto de serviço do Wix SDK", () => {
    const parsed = extractWixServicePricingAndDuration({
      name: "Platinado ",
      payment: { rateType: "FIXED", fixed: { price: { value: "160", currency: "BRL" } } },
      schedule: { availabilityConstraints: { sessionDurations: [60] } },
    });
    assert.equal(parsed.name, "Platinado");
    assert.equal(parsed.price, 160);
    assert.equal(parsed.formattedPrice, "R$ 160,00");
    assert.equal(parsed.durationMinutes, 60);
  });
});
