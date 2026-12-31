import { Autocomplete } from "@base-ui/react/autocomplete";
import { Button } from "@base-ui/react/button";
import { Field } from "@base-ui/react/field";
import { Input } from "@base-ui/react/input";
import { Select } from "@base-ui/react/select";

import "./controls.css";

export function InputField({
  label,
  ...props
}: Omit<Input.Props, "className"> & { label: string }) {
  return (
    <Field.Root className="fs-field">
      <Field.Label>{label}</Field.Label>
      <Input {...props} className="fs-control fs-input" />
    </Field.Root>
  );
}

export function SteamIdField(props: {
  label: string;
  name: string;
  value: string;
  onChange: Input.Props["onChange"];
}) {
  return (
    <InputField
      {...props}
      required
      minLength={17}
      maxLength={17}
      pattern="[0-9]{17}"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
    />
  );
}

interface SelectFieldProps<Value extends string | number> {
  label: string;
  name: string;
  value: Value | null;
  options: { value: Value; label: string; disabled?: boolean }[];
  onChange: (value: Value) => void;
  placeholder?: string;
  disabled?: boolean;
}

export function SelectField<Value extends string | number>({
  label,
  name,
  value,
  options,
  onChange,
  placeholder = "Select an option",
  disabled = false,
}: SelectFieldProps<Value>) {
  return (
    <div className="fs-field">
      <Select.Root<Value>
        name={name}
        value={value}
        items={options}
        disabled={disabled || !options.length}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <Select.Label>{label}</Select.Label>
        <Select.Trigger className="fs-control fs-select">
          <Select.Value className="fs-select-value" placeholder={placeholder} />
          <Select.Icon aria-hidden="true">
            <span className="fs-caret" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner className="fs-positioner" alignItemWithTrigger={false} sideOffset={6}>
            <Select.Popup className="fs-menu">
              <Select.List className="fs-options">
                {options.map((option) => (
                  <Select.Item
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                    className="fs-option"
                  >
                    <Select.ItemText>{option.label}</Select.ItemText>
                    <Select.ItemIndicator aria-hidden="true" className="fs-check">
                      ✓
                    </Select.ItemIndicator>
                  </Select.Item>
                ))}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}

export function AutocompleteField({
  label,
  name,
  value,
  options,
  onChange,
}: {
  label: string;
  name: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <Field.Root className="fs-field" name={name}>
      <Autocomplete.Root items={options} value={value} onValueChange={onChange}>
        <Field.Label>{label}</Field.Label>
        <div className="fs-autocomplete">
          <Autocomplete.Input
            className="fs-control fs-input"
            required
            autoComplete="off"
            spellCheck={false}
          />
          <Autocomplete.Trigger
            className="fs-autocomplete-toggle"
            aria-label={"Show suggestions for " + label}
          >
            <span className="fs-caret" aria-hidden="true" />
          </Autocomplete.Trigger>
        </div>
        <Autocomplete.Portal>
          <Autocomplete.Positioner className="fs-positioner" sideOffset={6}>
            <Autocomplete.Popup className="fs-menu">
              <Autocomplete.Empty className="fs-empty">No matching suggestions.</Autocomplete.Empty>
              <Autocomplete.List className="fs-options">
                {(option: string) => (
                  <Autocomplete.Item key={option} value={option} className="fs-option">
                    {option}
                  </Autocomplete.Item>
                )}
              </Autocomplete.List>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      </Autocomplete.Root>
    </Field.Root>
  );
}

export function ActionButton({
  type = "button",
  variant = "secondary",
  ...props
}: Omit<Button.Props, "className"> & {
  variant?: "primary" | "secondary";
}) {
  return <Button {...props} type={type} className="fs-control fs-button" data-variant={variant} />;
}
