// The header user menu: MenuButton pulls React Aria's popover/overlay stack (~38 kB gzip).
import { MenuButton } from '@mish/ui/menu';
import { texts } from '../texts';

export default function UserMenu() {
  return (
    <MenuButton items={[{ id: 'logout', label: texts.list.logout }]} onNavy>
      {texts.list.user}
    </MenuButton>
  );
}
