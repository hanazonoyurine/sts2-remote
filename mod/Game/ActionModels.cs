namespace Sts2Remote.Game;

internal sealed class ApiException : Exception
{
    public int StatusCode { get; }
    public string Code { get; }
    public object? Details { get; }
    public bool Retryable { get; }

    public ApiException(int statusCode, string code, string message, object? details = null, bool retryable = false)
        : base(message)
    {
        StatusCode = statusCode;
        Code = code;
        Details = details;
        Retryable = retryable;
    }
}

internal sealed class ActionRequest
{
    public string? Action { get; set; }
    public string? ClientRequestId { get; set; }
    public int? OptionIndex { get; set; }
    public int? TargetIndex { get; set; }
    public int? CardIndex { get; set; }
    public int? CardCid { get; set; }
    public string? Tool { get; set; }
    public string? Mode { get; set; }
    public int? X { get; set; }
    public int? Y { get; set; }
    /// <summary>是否等待动作后的界面稳定阶段；网页端自带过场时传 false，避免重复等待动画。</summary>
    public bool? WaitSettled { get; set; }
}

internal sealed class ActionOutcome
{
    public string Status { get; init; } = "completed";
    public bool Stable { get; init; } = true;
    public string Message { get; init; } = "Action completed.";

    public static ActionOutcome Completed(string message = "Action completed.") =>
        new() { Status = "completed", Stable = true, Message = message };

    public static ActionOutcome Pending(string message = "Action queued but state is still transitioning.") =>
        new() { Status = "pending", Stable = false, Message = message };
}