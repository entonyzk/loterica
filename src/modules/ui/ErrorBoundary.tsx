import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  resetCount: number;
}

const MAX_AUTO_RESET_ATTEMPTS = 3;

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, resetCount: 0 };
  }

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Log seguro sem expor stack traces ou dados sensíveis na interface.
    console.error('[ErrorBoundary] Falha inesperada de renderização:', {
      name: error?.name ?? 'Error',
      message: error?.message ?? 'Erro desconhecido',
      hasComponentStack: Boolean(info?.componentStack),
    });
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      resetCount: prev.resetCount + 1,
    }));
    this.props.onReset?.();
  };

  private handleReload = (): void => {
    window.location.assign('/');
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const canRetryInline = this.state.resetCount < MAX_AUTO_RESET_ATTEMPTS;

    return (
      <div
        role="alert"
        className="flex min-h-[60vh] items-center justify-center bg-[#0A0B0E] px-4 py-12 text-[#F1F2F4]"
      >
        <div className="w-full max-w-md rounded-xl border border-white/10 bg-[#12141A] p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-[#D4AF37]/30 bg-[#D4AF37]/10 text-[#E5C158]">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 font-display text-lg font-semibold text-[#F1F2F4]">
            Não foi possível exibir esta tela
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-neutral-300">
            Ocorreu um erro inesperado ao renderizar este módulo. Seus dados salvos no servidor
            não foram alterados.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            {canRetryInline && (
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-semibold text-[#0A0B0E] transition-colors hover:bg-[#E5C158] cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Tentar novamente
              </button>
            )}
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-2 rounded-lg border border-white/12 bg-[#181B22] px-4 py-2 text-xs font-medium text-neutral-200 transition-colors hover:border-[#D4AF37]/40 cursor-pointer"
            >
              Voltar ao início
            </button>
          </div>
          {!canRetryInline && (
            <p className="mt-4 text-xs text-neutral-400">
              Várias tentativas falharam nesta sessão. Recarregue a página inicial para restaurar
              o aplicativo.
            </p>
          )}
        </div>
      </div>
    );
  }
}
