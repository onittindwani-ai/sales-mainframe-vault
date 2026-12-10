import { Lead } from '../db/leads';
import { REP_NAME } from '../config/business';

export interface TemplateVars {
  first_name: string;
  full_name: string;
  company_name: string;
  location: string;
  rep_name: string;
  exact_location: string;
  price: string;
}

export function buildTemplateVars(lead: Lead): TemplateVars {
  const firstName =
    lead.contact_name != null && lead.contact_name.trim().length > 0
      ? lead.contact_name.trim().split(/\s+/)[0] ?? 'there'
      : 'there';

  const fullName = lead.contact_name ?? '';
  const companyName = lead.company_name ?? 'your business';
  const exactLocation =
    lead.exactLocationToUseForSms ??
    lead.location ??
    'your area';
  const locationDisplay = exactLocation;

  return {
    first_name: firstName,
    full_name: fullName,
    company_name: companyName,
    location: locationDisplay,
    rep_name: REP_NAME,
    exact_location: exactLocation,
    price: '',
  };
}

export function substituteVariables(
  template: string,
  vars: TemplateVars,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      return vars[key as keyof TemplateVars];
    }
    return match;
  });
}
