import { author, license, version } from "../package.json";

export const CREDIT_NAME = `Spectrum v${version}`;
export const CREDIT_AUTHOR = author;
export const COPYRIGHT_YEAR = 2026;
export const PROJECT_LICENSE = license;
export const PROJECT_LICENSE_URL = import.meta.env.PROD
  ? `${import.meta.env.BASE_URL}LICENSE`
  : "https://www.gnu.org/licenses/gpl-3.0.html";
