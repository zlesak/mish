// React Aria's locale (#491): the shell wraps the page in AppLocaleProvider once. React Aria's locale context lives in
// the shell's one copy of React Aria (every @mish/ui entry is a shell-provided singleton, MF-01), so the remotes'
// components inside the page see it too.
export { AppLocaleProvider, LocaleProvider, ariaLocale, type LocaleProviderProps } from '../primitives/Locale/Locale';
