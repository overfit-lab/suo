import { Label } from "./components/ui/label";
import { Checkbox } from "./components/ui/checkbox";
import { Input } from "./components/ui/input";
const fieldNames: Record<string, string> = {
  row: "表格行",
  amount: "金额",
  total: "合计",
};
export function SampleFields({
  value,
  label = "样本",
  edit,
}: {
  value: unknown;
  label?: string;
  edit?: (next: unknown) => void;
}) {
  if (value !== null && typeof value === "object") {
    return (
      <fieldset>
        <legend>{label}</legend>
        {Object.entries(value).map(([key, child]) => (
          <SampleFields
            key={key}
            label={
              Array.isArray(value)
                ? `第 ${Number(key) + 1} 项`
                : fieldNames[key] || key
            }
            value={child}
            edit={
              edit
                ? (next) =>
                    edit(
                      Array.isArray(value)
                        ? value.with(Number(key), next)
                        : { ...value, [key]: next },
                    )
                : undefined
            }
          />
        ))}
      </fieldset>
    );
  }
  if (!edit || value === null)
    return (
      <div className="row">
        <span>{label}</span>
        <strong>
          {value === null
            ? "空"
            : typeof value === "boolean"
              ? value
                ? "是"
                : "否"
              : String(value)}
        </strong>
      </div>
    );
  return (
    <Label>
      {label}
      {typeof value === "boolean" ? (
        <Checkbox
          checked={value}
          onCheckedChange={(checked) => edit(checked === true)}
        />
      ) : (
        <Input
          required
          type={typeof value === "number" ? "number" : "text"}
          step="any"
          defaultValue={String(value)}
          onChange={(event) =>
            edit(
              typeof value === "number"
                ? event.target.valueAsNumber
                : event.target.value,
            )
          }
        />
      )}
    </Label>
  );
}
