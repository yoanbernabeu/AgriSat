// Libellés des codes culture PAC les plus courants (référentiel télépac).
// Liste non exhaustive : un code inconnu est affiché tel quel (PRD §4.4 :
// au POC le code culture est une simple étiquette).
const CULTURES = {
  BTH: 'Blé tendre d’hiver',
  BTP: 'Blé tendre de printemps',
  BDH: 'Blé dur d’hiver',
  BDP: 'Blé dur de printemps',
  ORH: 'Orge d’hiver',
  ORP: 'Orge de printemps',
  AVH: 'Avoine d’hiver',
  AVP: 'Avoine de printemps',
  SGH: 'Seigle d’hiver',
  TTH: 'Triticale d’hiver',
  EPE: 'Épeautre',
  SRS: 'Sarrasin',
  MIS: 'Maïs',
  MIE: 'Maïs ensilage',
  MID: 'Maïs doux',
  CZH: 'Colza d’hiver',
  CZP: 'Colza de printemps',
  TRN: 'Tournesol',
  SOJ: 'Soja',
  LIH: 'Lin non textile d’hiver',
  LIP: 'Lin non textile de printemps',
  LIF: 'Lin fibres',
  CHV: 'Chanvre',
  BTN: 'Betterave non fourragère',
  BVF: 'Betterave fourragère',
  PTC: 'Pomme de terre de consommation',
  PTF: 'Pomme de terre féculière',
  LUZ: 'Luzerne',
  TRE: 'Trèfle',
  PPH: 'Prairie permanente (herbe prédominante)',
  PRL: 'Prairie en rotation longue',
  PTR: 'Autre prairie temporaire (≤ 5 ans)',
  J5M: 'Jachère (≤ 5 ans)',
  J6S: 'Jachère (≥ 6 ans)',
  JAC: 'Jachère',
  BTA: 'Bande tampon',
  VRG: 'Verger',
  VRC: 'Vigne — raisins de cuve',
  VRT: 'Vigne — raisins de table',
};

export function libelleCulture(code) {
  if (!code) return 'Culture non renseignée';
  return CULTURES[code.toUpperCase()] ?? `Culture ${code.toUpperCase()}`;
}
