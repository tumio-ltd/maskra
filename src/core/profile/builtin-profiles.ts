/**
 * Built-in Document Profiles (07 Specification / WP-108)
 * Pre-calibrated presets for insurance policies, contracts, invoices, resumes, and screenshots.
 * @module maskra/core/profile/builtin-profiles
 */

import { PiiEntityType } from '../types/pii.js';
import type { DocumentProfile } from './profile.interface.js';

export const INSURANCE_POLICY_PROFILE: DocumentProfile = {
  profileId: 'insurance_policy',
  name: '金融保险保单',
  description: '面向机动车保单、人寿健康险保单与责任险保单的高保真脱敏配置',
  activeEntities: [
    PiiEntityType.PERSON,
    PiiEntityType.ID_CARD,
    PiiEntityType.SSN,
    PiiEntityType.PASSPORT,
    PiiEntityType.PHONE,
    PiiEntityType.ADDRESS,
    PiiEntityType.ORG,
    PiiEntityType.CREDIT_CARD,
    PiiEntityType.IBAN,
    PiiEntityType.CUSTOM,
  ],
  domainWhitelist: [
    'configs/whitelists/insurance_domain_whitelist.json',
    'configs/whitelists/corporate_public_whitelist.json',
  ],
  enableCorporateSRL: true,
  corporateExemptionLevel: 'balanced',
  maskVehicleId: true,
  paddingRatio: 0.04,
};

export const COMMERCIAL_CONTRACT_PROFILE: DocumentProfile = {
  profileId: 'commercial_contract',
  name: '商业买卖与技术合作合同',
  description: '面向采购合同、保密协议 (NDA) 与技术服务协议的高密脱敏配置',
  activeEntities: [
    PiiEntityType.PERSON,
    PiiEntityType.PHONE,
    PiiEntityType.ID_CARD,
    PiiEntityType.SSN,
    PiiEntityType.ORG,
    PiiEntityType.USCC,
    PiiEntityType.TAX_ID,
    PiiEntityType.CREDIT_CARD,
    PiiEntityType.IBAN,
    PiiEntityType.CORP_BANK_ACCOUNT,
    PiiEntityType.EMAIL,
    PiiEntityType.LEGAL_REP,
  ],
  domainWhitelist: ['configs/whitelists/corporate_public_whitelist.json'],
  enableCorporateSRL: true,
  corporateExemptionLevel: 'balanced',
  maskVehicleId: false,
  paddingRatio: 0.04,
};

export const VAT_INVOICE_PROFILE: DocumentProfile = {
  profileId: 'vat_invoice',
  name: '增值税发票与财务凭证',
  description: '面向增值税专票/普票及银行结算回单的脱敏配置',
  activeEntities: [
    PiiEntityType.ORG,
    PiiEntityType.USCC,
    PiiEntityType.TAX_ID,
    PiiEntityType.ADDRESS,
    PiiEntityType.PHONE,
    PiiEntityType.IBAN,
    PiiEntityType.CORP_BANK_ACCOUNT,
  ],
  domainWhitelist: ['configs/whitelists/corporate_public_whitelist.json'],
  enableCorporateSRL: true,
  corporateExemptionLevel: 'balanced',
  maskVehicleId: false,
  paddingRatio: 0.04,
};

export const HR_RESUME_PROFILE: DocumentProfile = {
  profileId: 'hr_resume',
  name: '人事档案与求职简历',
  description: '面向个人求职简历与内部背调报告的隐私脱敏配置',
  activeEntities: [
    PiiEntityType.PERSON,
    PiiEntityType.PHONE,
    PiiEntityType.EMAIL,
    PiiEntityType.ID_CARD,
    PiiEntityType.SSN,
    PiiEntityType.PASSPORT,
    PiiEntityType.TAX_ID,
    PiiEntityType.ADDRESS,
    PiiEntityType.ORG,
  ],
  enableCorporateSRL: false,
  corporateExemptionLevel: 'strict',
  maskVehicleId: false,
  paddingRatio: 0.04,
};

export const CHAT_SCREENSHOT_PROFILE: DocumentProfile = {
  profileId: 'chat_screenshot',
  name: '即时通讯与办公聊天截图',
  description: '面向微信/钉钉/飞书聊天记录截图的高灵敏度隐私保护',
  activeEntities: [
    PiiEntityType.PERSON,
    PiiEntityType.PHONE,
    PiiEntityType.ID_CARD,
    PiiEntityType.SSN,
    PiiEntityType.PASSPORT,
    PiiEntityType.TAX_ID,
    PiiEntityType.EMAIL,
    PiiEntityType.ORG,
    PiiEntityType.CREDIT_CARD,
    PiiEntityType.IBAN,
  ],
  enableCorporateSRL: false,
  corporateExemptionLevel: 'strict',
  maskVehicleId: false,
  paddingRatio: 0.04,
};

export const INTERNATIONAL_COMPLIANCE_PROFILE: DocumentProfile = {
  profileId: 'international_compliance',
  name: 'International Compliance (US / UK / EU)',
  description:
    'Preset optimized for North American, UK, and European PII, tax, banking, and identity documents',
  activeEntities: [
    PiiEntityType.PERSON_EN,
    PiiEntityType.ADDRESS_EN,
    PiiEntityType.PHONE,
    PiiEntityType.EMAIL,
    PiiEntityType.SSN,
    PiiEntityType.PASSPORT,
    PiiEntityType.IBAN,
    PiiEntityType.CREDIT_CARD,
    PiiEntityType.TAX_ID,
    PiiEntityType.CORP_BANK_ACCOUNT,
    PiiEntityType.ORG,
    PiiEntityType.CUSTOM,
  ],
  enableCorporateSRL: true,
  corporateExemptionLevel: 'balanced',
  maskVehicleId: false,
  paddingRatio: 0.04,
};

export const BUILTIN_PROFILES: Record<string, DocumentProfile> = {
  insurance_policy: INSURANCE_POLICY_PROFILE,
  commercial_contract: COMMERCIAL_CONTRACT_PROFILE,
  vat_invoice: VAT_INVOICE_PROFILE,
  hr_resume: HR_RESUME_PROFILE,
  chat_screenshot: CHAT_SCREENSHOT_PROFILE,
  international_compliance: INTERNATIONAL_COMPLIANCE_PROFILE,
};
