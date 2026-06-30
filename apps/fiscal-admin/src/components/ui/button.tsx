import Link from "next/link";
import clsx from "clsx";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md";

const variantClasses: Record<ButtonVariant, string> = {
  primary: "ui-button ui-button-primary",
  secondary: "ui-button ui-button-secondary",
  ghost: "ui-button ui-button-ghost",
  danger: "ui-button ui-button-danger"
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "min-w-[108px] px-3 py-2 text-xs",
  md: "min-w-[132px] px-4 py-2.5 text-sm"
};

interface ButtonProps extends ComponentPropsWithoutRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  className,
  variant = "primary",
  size = "md",
  type = "button",
  ...props
}: ButtonProps) {
  return <button type={type} className={clsx(variantClasses[variant], sizeClasses[size], className)} {...props} />;
}

interface LinkButtonProps {
  href: string;
  children: ReactNode;
  className?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function LinkButton({ href, children, className, variant = "primary", size = "md" }: LinkButtonProps) {
  return (
    <Link href={href} className={clsx(variantClasses[variant], sizeClasses[size], className)}>
      {children}
    </Link>
  );
}
