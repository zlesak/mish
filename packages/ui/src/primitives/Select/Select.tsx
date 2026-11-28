import {
  Button,
  FieldError,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Select as AriaSelect,
  SelectValue,
  Text,
  type Key,
  type SelectProps as AriaSelectProps,
} from 'react-aria-components';
import { Icon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import field from '../Field/Field.module.css';
import styles from './Select.module.css';

export interface SelectOption {
  id: Key;
  label: string;
  isDisabled?: boolean;
}

export interface SelectProps extends Omit<
  AriaSelectProps<SelectOption, 'single'>,
  'className' | 'style' | 'children' | 'items' | 'placeholder'
> {
  label: string;
  options: SelectOption[];
  /** Text shown while nothing is selected (from the text catalogue). */
  placeholder: string;
  description?: string;
  errorMessage?: string;
  className?: string;
}

/** Single select over React Aria `Select` (listbox in a popover, typeahead, keyboard). */
export function Select({ label, options, placeholder, description, errorMessage, className, ...props }: SelectProps) {
  const disabledKeys = options.filter((o) => o.isDisabled).map((o) => o.id);
  return (
    <AriaSelect
      {...props}
      placeholder={placeholder}
      disabledKeys={disabledKeys}
      validationBehavior="aria"
      className={cx(field.field, className)}
    >
      <Label className={field.label}>
        {label}
        {props.isRequired ? (
          <span className={field.required} aria-hidden="true">
            *
          </span>
        ) : null}
      </Label>
      <Button className={cx(field.control, styles.trigger)}>
        <SelectValue className={styles.value} />
        <span className={styles.chevron} aria-hidden="true" />
      </Button>
      {description ? (
        <Text slot="description" className={field.description}>
          {description}
        </Text>
      ) : null}
      <FieldError className={field.error}>
        <Icon name="danger" />
        {errorMessage}
      </FieldError>
      <Popover className={styles.popover}>
        <ListBox items={options} className={styles.listbox}>
          {(option) => (
            <ListBoxItem id={option.id} textValue={option.label} className={styles.option}>
              {({ isSelected }) => (
                <>
                  {option.label}
                  {isSelected ? <Icon name="success" /> : null}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </AriaSelect>
  );
}
