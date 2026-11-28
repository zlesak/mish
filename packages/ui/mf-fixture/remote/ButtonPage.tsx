// A remote page that renders only a Button and pushes a toast to the shell's region.
import { Button } from '@mish/ui/button';
import { showToast } from '@mish/ui/toast';
import { texts } from '../texts';

export default function ButtonPage() {
  return <Button onPress={() => showToast({ tone: 'success', title: texts.toast })}>{texts.button}</Button>;
}
